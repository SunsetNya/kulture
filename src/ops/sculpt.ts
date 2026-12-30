// Operaciones de escultura: trazos descritos con datos sobre mallas normales (una arcilla horneada, una esfera
// subdividida...). Los caminos se dan en coordenadas del mundo, que es donde la IA ve el modelo en las imágenes.

import { type Vec3, v3, m4, rv, r3 } from "../math/vec.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { refine, rounded } from "../mesh/refine.ts"
import { reliefOf } from "../mesh/relief.ts"
import { maskVertices, vertexNormals } from "../mesh/edit.ts"
import { maskAtVertices } from "../mesh/displace.ts"
import { evaluate } from "../core/modifiers.ts"
import { normalizeMask } from "../tex/grammar.ts"
import { shapeOf } from "./surface.ts"
import { pick } from "./util.ts"
import type { SculptResult } from "../mesh/sculpt.ts"
import { SCULPT_KINDS } from "../mesh/strokes.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { lazily } from "../core/lazy.ts"

const sculpt = lazily(import.meta.url)<typeof import("../mesh/sculpt.ts")>("../mesh/sculpt.ts")

type MeshObj = Obj & { mesh: PolyMesh }
/** Los pinceles cuya fuerza son metros. */
const METRES = new Set(["draw", "inflate", "crease", "clay", "scrape", "layer"])

/** Pasa puntos del mundo al espacio local del objeto y devuelve también el factor de escala. */
function toLocal(tx: Tx, o: MeshObj, points: Vec3[], space: string): { points: Vec3[]; scale: number; world: number[] } {
  const world = worldMatrix(tx.state, o)
  if (space === "local") return { points, scale: 1, world }
  const inv = m4.invert(world)
  const det = world[0] * (world[5] * world[10] - world[6] * world[9]) - world[4] * (world[1] * world[10] - world[2] * world[9]) + world[8] * (world[1] * world[6] - world[2] * world[5])
  return { points: points.map((p) => m4.point(inv, p)), scale: 1 / Math.cbrt(Math.abs(det) || 1), world }
}

/** Si el trazo no tocó nada, explica a qué distancia queda la superficie. */
function requireTouch(o: MeshObj, r: SculptResult, first: Vec3, radius: number, world: number[]): void {
  if (r.touched) return
  let best = -1, bd = Infinity
  for (let v = 0; v < o.mesh.nv; v++) {
    const d = Math.hypot(o.mesh.P[v * 3] - first[0], o.mesh.P[v * 3 + 1] - first[1], o.mesh.P[v * 3 + 2] - first[2])
    if (d < bd) {
      bd = d
      best = v
    }
  }
  throw new KultureError("no_effect", `El trazo no tocó la malla de "${o.id}".`, {
    hint: bd < radius
      ? "Ahí hay malla, pero nada que se pueda tocar: lo impiden `faces`, `protect` o `mask`."
      : best >= 0
        ? `El punto de la superficie más cercano al inicio del trazo está en ${JSON.stringify(rv(m4.point(world, o.mesh.vert(best))))} (mundo), a ${r3(bd)} m; el radio es ${r3(radius)} m. Acerca el camino a la superficie o sube el radio.`
        : "La malla no tiene vértices.",
  })
}

function report(tx: Tx, o: MeshObj, on: Stage, r: SculptResult, radius: number) {
  const n = on.put(r.mesh)
  if (r.touched < 12)
    tx.warnings.push(`"${o.id}": el trazo solo movió ${r.touched} vértices. La malla es gruesa para un pincel de ${r3(radius)} m: con \`detail: ${r3(radius / 6)}\` se afina sola por donde pase, o esculpe en un nivel más fino (\`level\`).`)
  const b = r.mesh.bbox()
  return { id: n.id, touched: r.touched, of: r.mesh.nv, dabs: r.dabs, maxMove: r3(r.maxMove), ...(on.level ? { level: on.level } : {}), min: rv(b.min), max: rv(b.max) }
}

/** La malla en la que se esculpe, y qué se hace con ella al acabar. */
type Stage = { readonly mesh: PolyMesh; readonly level: number; readonly put: (m: PolyMesh) => Obj }
/**
 * Sin nivel, la malla base. Con él, lo que sale de dividirla tantas veces: lo esculpido ahí se guarda aparte, en su modificador de subdivisión, y
 * se puede seguir cambiando la forma grande sin perderlo.
 */
function stageOf(tx: Tx, o: MeshObj, level: number | undefined): Stage {
  if (!level) return { mesh: o.mesh, level: 0, put: (m) => tx.setMesh(o.id, m) }
  let mods = [...o.modifiers], i = mods.findIndex((m) => m.type === "subdivision")
  if (i < 0) (mods = [{ type: "subdivision", levels: level, simple: false }, ...mods]), (i = 0)
  const sub = mods[i] as Extract<Obj["modifiers"][number], { type: "subdivision" }>, now = { ...sub, levels: Math.max(sub.levels, level) }, finer = (now.relief ?? []).filter((r) => r.level > level), coarser = (now.relief ?? []).filter((r) => r.level < level)
  const given = evaluate(o.mesh, mods.slice(0, i), o.smooth).mesh, faces = given.FV.length * 4 ** (level - 1)
  if (faces > 2_000_000) throw new KultureError("too_heavy", `En el nivel ${level}, "${o.id}" tendría ${faces} caras.`, { path: "level", hint: "Baja el nivel." })
  const until = (relief: typeof coarser): PolyMesh => { const r = evaluate(given, [{ ...now, levels: level, relief }], o.smooth); if (r.trouble?.error) throw r.trouble.error; return r.mesh }
  const bare = until(coarser), mesh = until((now.relief ?? []).filter((r) => r.level <= level))
  return { mesh, level, put: (m) => { const mine = reliefOf(bare, m, level); mods[i] = { ...now, relief: [...coarser, ...(mine.at.length ? [mine] : []), ...finer] }; return tx.update(o.id, { modifiers: mods }) } }
}

/** Cuánto deja tocar cada vértice: `faces`, solo esas; `protect`, esas no; `mask`, un dibujo de 0 a 1. */
function allowed(tx: Tx, o: MeshObj, mesh: PolyMesh, p: Record<string, any>): Float64Array | undefined {
  if (p.faces === undefined && p.protect === undefined && p.mask === undefined) return undefined
  const like = { ...o, mesh }, out = new Float64Array(mesh.nv).fill(1)
  if (p.faces !== undefined) { const on = maskVertices(mesh, pick(like, p.faces)); for (let v = 0; v < out.length; v++) if (!on[v]) out[v] = 0 }
  if (p.protect !== undefined) { const on = maskVertices(mesh, pick(like, p.protect, "protect")); for (let v = 0; v < out.length; v++) if (on[v]) out[v] = 0 }
  if (p.mask !== undefined) { const { values, warnings } = maskAtVertices(shapeOf(tx.state, o, mesh), normalizeMask(p.mask, "mask"), vertexNormals(mesh)); tx.warnings.push(...warnings); for (let v = 0; v < out.length; v++) out[v] *= values[v] }
  if (!out.some((v) => v > 0)) throw new KultureError("empty_selection", "Lo que se protege o la máscara no dejan nada que esculpir.", { path: p.mask !== undefined ? "mask" : "protect" })
  return out
}

/** La malla afinada solo por donde va a pasar el pincel. */
function finer(o: MeshObj, mesh: PolyMesh, paths: readonly Vec3[], radius: number, size: number, mirror: number | null): PolyMesh {
  const all = mirror === null ? [paths] : [paths, paths.map((q) => q.map((c, i) => (i === mirror ? -c : c)) as Vec3)], close = new Uint8Array(mesh.nf), reach = radius * 1.15
  for (let f = 0; f < mesh.nf; f++) {
    // La bola de la cara contra cada tramo del camino
    const V = mesh.face(f).map((v) => mesh.vert(v)), c = V.reduce((s, q) => v3.add(s, v3.scale(q, 1 / V.length)), [0, 0, 0] as Vec3), r = Math.max(...V.map((q) => v3.dist(q, c)))
    for (const path of all) for (let i = 0; i < Math.max(1, path.length - 1) && !close[f]; i++) { const a = path[i], b = path[i + 1] ?? a, u = v3.sub(b, a), t = Math.max(0, Math.min(1, v3.dot(v3.sub(c, a), u) / (v3.dot(u, u) || 1))); if (v3.dist(c, v3.add(a, v3.scale(u, t))) < reach + r) close[f] = 1 }
  }
  if (!close.some((x) => x)) return mesh
  const r = refine(mesh, size, { mask: close, maxFaces: 1_500_000 })
  if (r.stopped) throw new KultureError("too_heavy", `Con \`detail\` ${r3(size)} a "${o.id}" le saldrían demasiadas caras.`, { path: "detail", hint: "Súbelo, o usa un radio menor." })
  return rounded(mesh, r, o.smooth)
}

function guardClay(o: Obj): void {
  if (o.clay)
    throw new KultureError("clay_locked", `"${o.id}" todavía es arcilla: hornéala antes de esculpir.`, {
      hint: "clay.bake la convierte en malla; mientras sea arcilla se modela moviendo sus piezas con clay.update.",
      example: { op: "clay.bake", target: o.id, resolution: 128 },
    })
}

const common = {
  target: S.ref("Objeto de malla (no arcilla sin hornear)."),
  radius: S.num("Radio del pincel en metros.", { min: 1e-5 }),
  falloff: S.enum(["smooth", "sharp", "flat"], "Caída del pincel: smooth (suave), sharp (puntiagudo) o flat (plano con borde).", { default: "smooth" }),
  symmetry: S.axis('Repite el trazo reflejado en ese eje local ("x" para izquierda/derecha).', { optional: true }),
  space: S.enum(["world", "local"], "Espacio de las coordenadas.", { default: "world" }),
  faces: S.faces("Solo toca estas caras (una región, lo que mira a un lado…)."), protect: S.faces("Estas caras no se tocan."),
  mask: S.any('Dibujo de 0 a 1 que dice cuánto se toca cada punto: { cavity: … }, { noise: { size: 0.02 } }… (help { topic: "masks" }).', { optional: true }),
  detail: S.num("Afina la malla por donde pasa el pincel hasta que sus aristas midan esto (metros): barro donde hace falta y en ningún otro sitio. Un sexto del radio va bien.", { optional: true, min: 1e-6 }),
  level: S.int("Esculpe en ese nivel de subdivisión (1 a 6) en vez de en la malla base. Se guarda aparte: después se puede cambiar la forma grande, posarla o quitarlo, y los detalles van con ella.", { optional: true, min: 1, max: 6 }),
}
/** Lo que comparten los trazos antes de empezar. */
function ready(tx: Tx, o: MeshObj, p: Record<string, any>, points: readonly Vec3[], radius: number, scale: number): { on: Stage; mesh: PolyMesh; allow: Float64Array | undefined } {
  if (p.detail !== undefined && p.level) throw new KultureError("bad_params", "O se afina la malla (`detail`) o se esculpe en un nivel (`level`): los dos a la vez no.", { path: "detail" })
  const on = stageOf(tx, o, p.level), mesh = p.detail !== undefined ? finer(o, on.mesh, points, radius, p.detail * scale, p.symmetry ?? null) : on.mesh
  return { on, mesh, allow: allowed(tx, o, mesh, p) }
}

defineOp({
  name: "sculpt.stroke",
  label: "Esculpir",
  summary:
    "Un trazo de escultura a lo largo de un camino de puntos. kind: draw (levanta barro; negativo lo hunde), inflate (hincha), clay (rellena hasta un plano, como pegar pellas), layer (una capa de la misma altura por donde pase), scrape (raspa lo que sobresale), crease (surco marcado), smooth (alisa), flatten (aplana), pinch (junta hacia el trazo), twist (retuerce) y hook (tira de la superficie por el camino: cuernos, púas, orejas). `strength`: metros en draw, inflate, clay, layer, scrape y crease; de 0 a 1 en smooth, flatten y pinch; grados en twist; en hook, 1 llega al final. Los puntos se pegan solos a la superficie (`snap`). Un solo punto es un toque.",
  params: {
    ...common,
    kind: S.enum([...SCULPT_KINDS], "Tipo de pincel.", { default: "draw" }),
    path: S.arr(S.vec3("Punto [x, y, z]."), "Camino del trazo (uno o más puntos).", { min: 1 }),
    strength: S.num("Metros en draw, inflate, clay, layer, scrape y crease; de 0 a 1 en smooth, flatten y pinch; grados en twist; en hook, qué parte del camino (1, todo).", { default: 0.01 }),
    taper: S.num("Puntas que se pierden: qué parte del trazo, en cada extremo, se va estrechando y aflojando. 0.3 en una arruga o un pliegue de la piel; 0, de golpe.", { default: 0, min: 0, max: 0.5 }),
    snap: S.bool("Pegar cada punto a la superficie más cercana.", { default: true }),
  },
  examples: [
    { target: "cabeza", kind: "draw", path: [[-0.06, -0.1, 1.82], [0, -0.115, 1.83], [0.06, -0.1, 1.82]], radius: 0.025, strength: 0.012 },
    { target: "cabeza", kind: "hook", path: [[0.05, 0, 1.95], [0.09, 0, 2.05], [0.1, 0.05, 2.15]], radius: 0.03, strength: 1, detail: 0.005, symmetry: "x" },
    { target: "cara", kind: "crease", path: [[-0.03, -0.1, 1.8], [0.03, -0.1, 1.8]], radius: 0.006, strength: 0.002, level: 3 },
    { target: "cabeza", kind: "crease", path: [[0.02, -0.11, 1.72], [0.05, -0.1, 1.7]], radius: 0.012, strength: 0.004, symmetry: "x" },
  ],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    guardClay(o)
    if ((p.kind === "smooth" || p.kind === "flatten" || p.kind === "pinch") && (p.strength < 0 || p.strength > 1))
      throw new KultureError("bad_params", `Con kind "${p.kind}", \`strength\` va de 0 a 1 (llegó ${p.strength}).`, { path: "strength", hint: "0.5 es un valor normal; para más efecto, repite el trazo." })
    const loc = toLocal(tx, o, p.path, p.space)
    if (p.kind === "hook" && p.path.length < 2) throw new KultureError("bad_params", "hook tira de la superficie por un camino: hacen falta dos puntos o más.", { path: "path" })
    const { on, mesh, allow } = ready(tx, o, p, loc.points, p.radius * loc.scale, loc.scale)
    const r = p.kind === "hook" ? sculpt().sculptHook(mesh, { path: loc.points, radius: p.radius * loc.scale, strength: p.strength === 0.01 ? 1 : p.strength, falloff: p.falloff, mirror: p.symmetry ?? null, size: (p.detail ?? 0) * loc.scale || null, sharp: o.smooth, ...(allow ? { allow } : {}) }) : sculpt().sculptStroke(mesh, {
      kind: p.kind,
      path: loc.points,
      radius: p.radius * loc.scale,
      ...(allow ? { allow } : {}),
      strength: METRES.has(p.kind) ? p.strength * loc.scale : p.strength,
      falloff: p.falloff,
      mirror: p.symmetry ?? null,
      snap: p.snap,
      taper: p.taper,
    })
    requireTouch({ ...o, mesh }, r, loc.points[0], p.radius * loc.scale, loc.world)
    const mid = p.path[Math.floor(p.path.length / 2)] as Vec3
    tx.focus(p.space === "local" ? tx.toWorld(o.id, mid) : mid)
    return report(tx, o, on, r, p.radius)
  },
})

defineOp({
  name: "sculpt.grab",
  label: "Agarrar y mover",
  summary:
    "Agarra la zona de superficie alrededor de `from` y la arrastra hasta `to`, estirando la malla con caída suave. Sirve para sacar una nariz, un mentón, una oreja, la punta de una cola, o para corregir proporciones sin tocar el resto.",
  params: {
    ...common,
    from: S.vec3("Punto que se agarra."),
    to: S.vec3("A dónde se lleva."),
    strength: S.num("Fracción del recorrido (1 = llega hasta `to`).", { default: 1, min: 0, max: 2 }),
  },
  examples: [{ target: "cabeza", from: [0, -0.115, 1.77], to: [0, -0.15, 1.765], radius: 0.035 }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    guardClay(o)
    const loc = toLocal(tx, o, [p.from, p.to], p.space)
    if (v3.dist(loc.points[0], loc.points[1]) < 1e-9) throw new KultureError("no_effect", "`from` y `to` son el mismo punto.")
    const { on, mesh, allow } = ready(tx, o, p, [loc.points[0]], p.radius * loc.scale, loc.scale), r = sculpt().sculptGrab(mesh, { ...(allow ? { allow } : {}), from: loc.points[0], to: loc.points[1], radius: p.radius * loc.scale, strength: p.strength, falloff: p.falloff, mirror: p.symmetry ?? null })
    requireTouch({ ...o, mesh }, r, loc.points[0], p.radius * loc.scale, loc.world)
    tx.focus(p.space === "local" ? tx.toWorld(o.id, p.to) : p.to)
    return report(tx, o, on, r, p.radius)
  },
})
