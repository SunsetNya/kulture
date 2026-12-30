// El terreno: montañas, valles y glaciares a partir de sus crestas (src/mesh/terrain.ts).

import { type Vec3, boxCenter, boxSize, r3, rv, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { S } from "../core/schema.ts"
import { worldBox } from "../core/doc.ts"
import type { Crags } from "../mesh/crag.ts"
import { lazily } from "../core/lazy.ts"

const crag = lazily(import.meta.url)<typeof import("../mesh/crag.ts")>("../mesh/crag.ts")
const terrain = lazily(import.meta.url)<typeof import("../mesh/terrain.ts")>("../mesh/terrain.ts")

const MOST = 12_000_000
const example = { op: "mesh.terrain", name: "pico", area: [[-2000, 1000], [2000, 5000]], ridges: [{ points: [[-1500, 3200, 300], [0, 3000, 1400], [1200, 3400, 700]], slope: 48 }], near: [0, 0, 400] }
const bad = (path: string, message: string, hint?: string): never => { throw new KultureError("bad_params", message, { path, ...(hint ? { hint } : {}), example }) }
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const tan = (deg: number): number => Math.tan((deg * Math.PI) / 180)

/** Un grupo de ajustes: los que se dan encima de los de siempre. `false` lo quita, un número es su `main`. */
function group(v: unknown, path: string, main: string, own: Record<string, number>): Record<string, number> {
  if (v === undefined || v === true) return own
  if (v === false) return { ...own, [main]: 0 }
  if (isNum(v)) return { ...own, [main]: v }
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad(path, `\`${path}\` es un número, false o { ${Object.keys(own).join(", ")} }.`)
  for (const [k, x] of Object.entries(v)) {
    if (!(k in own)) bad(`${path}.${k}`, `\`${path}\` no admite "${k}".`, `Lleva: ${Object.keys(own).join(", ")}.${suggest(k, Object.keys(own))}`)
    if (!isNum(x)) bad(`${path}.${k}`, `\`${path}.${k}\` es un número.`)
  }
  return { ...own, ...(v as Record<string, number>) }
}

/** Los trazos de nieve, cada tramo por su cuenta. */
function strokesOf(p: Record<string, any>): Float64Array {
  if (p.strokes === undefined) return new Float64Array(0)
  if (!p.near) bad("strokes", "Los trazos de nieve se ven desde `near`: falta decir desde dónde.")
  const out: number[] = [], say = "`strokes` es una lista de { points: [[x, y, z], …], radius, snow }."
  if (!Array.isArray(p.strokes)) bad("strokes", say)
  p.strokes.forEach((s: any, i: number) => {
    const pts = s?.points
    if (!Array.isArray(pts) || !pts.length || !pts.every((q: unknown) => Array.isArray(q) && q.length === 3 && q.every(isNum)) || !isNum(s.radius) || !(s.radius > 0 && s.radius < 60) || !isNum(s.snow)) bad(`strokes[${i}]`, say, "radius va en grados, de 0 a 60, y snow, en metros.")
    const seen = pts.map((q: Vec3) => v3.norm(v3.sub(q, p.near as Vec3)))
    for (let k = 0; k < Math.max(1, seen.length - 1); k++) out.push(...seen[k], ...(seen[k + 1] ?? seen[k]), (s.radius * Math.PI) / 180, s.snow)
  })
  return Float64Array.from(out)
}

defineOp({
  name: "mesh.terrain",
  label: "Crear terreno",
  summary: "Montañas, valles y glaciares en metros reales. Se dibujan con sus crestas (por dónde van y a qué altura) y salen las laderas, los barrancos que se ramifican, la roca con sus estratos y dónde se queda la nieve, que va en la marca `nieve` para que la use el material ({ mark: \"nieve\" }). Las crestas pasan por los puntos dados. Con `near`, la malla es más fina cuanto más cerca de quien mira.",
  params: {
    name: S.str("Nombre del objeto.", { optional: true }),
    area: S.any("El trozo de suelo, de una esquina a la otra: [[x, y], [x, y]]. Con tres puntos o más, su contorno.", {}),
    ridges: S.any("Crestas: [{ points: [[x, y, z], …], slope?, spread?, foot?, round?, jag? }]. Un punto solo es un pico aislado. slope: grados de sus laderas arriba, o [izquierda, derecha] según se recorre (45). spread: metros en los que la ladera se tiende (1500; más = más recta). foot: grados en los que acaba al tenderse, o [izquierda, derecha] (0); con slope 65, spread 100 y foot 42, una arista viva sobre una cara recta. round: radio de la cresta (4). jag: metros que suben y bajan sus dientes (12).", { default: [] }),
    base: S.any("Altura del suelo entre las montañas, o { z, tilt: [x, y], blend }: lo que sube por metro en cada eje y en cuántos metros se funde con las laderas.", { default: 0 }),
    blend: S.num("Metros en los que se funden dos crestas que se cruzan.", { default: 60, min: 0.01 }),
    warp: S.any("Cuánto se tuercen las crestas entre sus puntos, en metros, o { depth, size }.", { optional: true }),
    rough: S.any("Lo irregular de las laderas, en metros, o { depth, size }.", { optional: true }),
    gullies: S.any("Barrancos: hondura de los mayores en metros, o { depth, size, octaves, gain, branch, sharp }. size: ancho. branch: cuánto se ramifican (1). sharp: 0 lomas, 1 filos.", { optional: true }),
    rock: S.any("Bultos y grietas de la roca, en metros, o { depth, size, tall, facet }. tall: cuánto más altos que anchos. facet: 0 bultos redondeados, 1 bloques de caras planas (0.6).", { optional: true }),
    strata: S.any("Estratos: cuánto entran y salen, en metros, o { depth, size, dipX, dipY, bend }. size: grueso. dipX, dipY: metros que suben por metro hacia cada eje.", { optional: true }),
    snow: S.any("Nieve: su hondura en lo llano, en metros, o { depth, line, climb, hold, shed, hollow, patch, size, vein, dust, level, flute, fluteSize }. climb: metros más por kilómetro por encima de `line`. hold: grados que aguanta. shed: metros que pierde por cada grado de más. hollow: la de los huecos. patch y size: lo irregular y a qué escala. vein: 0 manchas, 1 hebras finas que se ramifican por las repisas. dust: la de las repisas (0 a 1). level: cuánto rellena los huecos (0 sigue la roca, 1 lisa). flute y fluteSize: acanaladuras. false = nada.", { optional: true }),
    strokes: S.any("Nieve puesta (o quitada) a mano, con trazos vistos desde `near`: [{ points: [[x, y, z], …], radius, snow }]. Los puntos solo dan la dirección en que se ven, así que valen a cualquier distancia. radius: grados. snow: metros que suma donde cae el trazo; negativo, roca a la vista.", { optional: true }),
    cracks: S.any("Grietas de un glaciar: { depth, size, long, heading, zones: [[x, y, radio, fuerza 0..1, heading?], …] }. heading: hacia dónde van, en grados desde +X hacia +Y; cada zona puede llevar el suyo. Van en la marca `grieta`.", { optional: true }),
    near: S.vec3("Desde dónde se va a mirar: los triángulos se ven todos del mismo tamaño, y lo que queda tapado va más basto.", { optional: true }),
    hidden: S.num("Con `near`: cuántas veces más basto va lo que no se ve desde allí (da sombra igual).", { default: 5, min: 1, max: 64 }),
    faces: S.int("Triángulos, más o menos.", { default: 400_000, min: 2000, max: MOST }),
    finest: S.num("El cuadro más pequeño, en metros.", { default: 0.25, min: 0.001 }),
    floor: S.num("Lo que quede por debajo de esta altura no se hace (lo tapa un glaciar, el mar…).", { optional: true }),
    seed: S.int("Otra montaña con las mismas crestas.", { default: 1, min: 0, max: 1e6 }),
    material: S.mat("Material que se le asigna.", { optional: true }),
  },
  examples: [example, { name: "glaciar", area: [[-1000, 0], [1000, 6000]], base: { z: -400, tilt: [0, 0.02] }, rough: { depth: 8, size: 900 }, cracks: { depth: 12, size: 25, zones: [[-600, 1500, 400, 1]] }, near: [0, 0, 0] }] as never,
  run(tx, p) {
    const given = p.area as [number, number][], drawn = Array.isArray(given) && given.length > 2
    if (!Array.isArray(given) || given.length < 2 || !given.every((c) => Array.isArray(c) && c.length === 2 && c.every(isNum))) bad("area", "`area` son dos esquinas del suelo, [[x menor, y menor], [x mayor, y mayor]], o su contorno, con tres puntos o más.")
    const side = (c: 0 | 1): number[] => given.map((q) => q[c]), a = drawn ? [[Math.min(...side(0)), Math.min(...side(1))], [Math.max(...side(0)), Math.max(...side(1))]] as [number, number][] : given
    if (!(a[1][0] > a[0][0] && a[1][1] > a[0][1])) bad("area", "`area` está vacía: primero la esquina de x e y menores, y después la de las mayores.")
    if (!Array.isArray(p.ridges)) bad("ridges", "`ridges` es una lista de crestas.")
    const spans: number[] = [], starts = [0]
    let high = -Infinity
    p.ridges.forEach((r: any, i: number) => {
      const at = `ridges[${i}]`, pts = Array.isArray(r) ? r : r?.points
      if (!Array.isArray(pts) || !pts.length || !pts.every((q: unknown) => Array.isArray(q) && q.length === 3 && q.every(isNum))) bad(`${at}.points`, "Una cresta son sus puntos, [[x, y, z], …].")
      const extra = Array.isArray(r) ? undefined : Object.keys(r).find((k) => !["points", "slope", "spread", "round", "jag", "foot"].includes(k))
      if (extra) bad(`${at}.${extra}`, `Una cresta no admite "${extra}".`, `Lleva points, slope, spread, foot, round y jag.${suggest(extra, ["points", "slope", "spread", "foot", "round", "jag"])}`)
      const slope = r.slope ?? 45, [left, right] = Array.isArray(slope) ? slope : [slope, slope], spread = r.spread ?? 1500, round = r.round ?? 4, jag = r.jag ?? 12, [footL, footR] = Array.isArray(r.foot) ? r.foot : [r.foot ?? 0, r.foot ?? 0]
      if (![left, right].every((v) => isNum(v) && v > 0 && v < 85)) bad(`${at}.slope`, "`slope` son grados, de 0 a 85, o dos: a la izquierda y a la derecha.")
      if (![footL, footR].every((v) => isNum(v) && v >= 0 && v < 85)) bad(`${at}.foot`, "`foot` son grados, de 0 a 85, o dos: a la izquierda y a la derecha.")
      if (!(isNum(spread) && spread > 0) || !(isNum(round) && round >= 0) || !(isNum(jag) && jag >= 0)) bad(at, "`spread`, `round` y `jag` son metros.")
      for (let k = 0; k < Math.max(1, pts.length - 1); k++) spans.push(...pts[k], ...(pts[k + 1] ?? pts[k]), tan(left), tan(right), spread, round, jag, tan(footL), tan(footR))
      starts.push(spans.length / crag().SPAN)
      for (const q of pts) high = Math.max(high, q[2])
    })
    const base = isNum(p.base) ? { z: p.base } : p.base
    if (!base || typeof base !== "object" || !isNum(base.z ?? 0)) bad("base", "`base` es una altura o { z, tilt, blend }.")
    const lowest = base.z ?? 0, tall = high > lowest ? high - lowest : 0, span = Math.max(a[1][0] - a[0][0], a[1][1] - a[0][1])
    // Las medidas de siempre salen de lo alta que es la montaña
    const big = tall || span / 10
    const warp = group(p.warp, "warp", "depth", { depth: 0.035 * tall, size: 0.5 * big }), rough = group(p.rough, "rough", "depth", { depth: 0.03 * tall, size: 0.5 * big })
    const gully = group(p.gullies, "gullies", "depth", { depth: 0.03 * tall, size: 0.2 * big, octaves: 6, gain: 0.5, branch: 1, sharp: 0.6 })
    const rock = group(p.rock, "rock", "depth", { depth: 0.006 * tall, size: 0.05 * big, tall: 1.6, facet: 0.6 }), bed = group(p.strata, "strata", "depth", { depth: 0.005 * tall, size: 0.04 * big, dipX: 0.05, dipY: 0.02, bend: 0.03 * big })
    const snow = group(p.snow, "snow", "depth", { depth: 3, line: lowest + 0.6 * tall, climb: 9, hold: 34, shed: 0.35, hollow: 8, patch: 12, size: 0.05 * big, vein: 0, dust: 0.6, level: 0.75, flute: 0, fluteSize: 12 })
    let crack = { depth: 0, size: 20, long: 150, heading: 0 } as Record<string, number>, zones: number[] = []
    if (p.cracks !== undefined && p.cracks !== false) {
      const { zones: z = [], ...rest } = p.cracks as Record<string, any>
      crack = group(rest, "cracks", "depth", { depth: 8, size: 20, long: 150, heading: 0 })
      if (!Array.isArray(z) || !z.length || !z.every((q: unknown) => Array.isArray(q) && (q.length === 4 || q.length === 5) && q.every(isNum))) bad("cracks.zones", "`zones` dice dónde hay grietas: [[x, y, radio, fuerza de 0 a 1, grados?], …].")
      zones = z.flatMap(([x, y, r, k, deg = crack.heading]: number[]) => [x, y, r, k, Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)])
    }
    const s: Crags = {
      spans: Float64Array.from(spans), starts: Int32Array.from(starts), base: lowest, tilt: base.tilt ?? [0, 0], apron: Math.max(0.01, base.blend ?? Math.max(1, 0.06 * tall)), blend: p.blend,
      warp: warp.depth, warpSize: warp.size, rough: rough.depth, roughSize: rough.size,
      gully: gully.depth, gullySize: gully.size, gullies: Math.max(0, Math.min(10, Math.round(gully.octaves))), gullyGain: gully.gain, branch: gully.branch, sharp: Math.max(0, Math.min(1, gully.sharp)),
      rock: rock.depth, rockSize: rock.size, tall: Math.max(0.1, rock.tall), facet: Math.max(0, Math.min(1, rock.facet)), bed: bed.depth, bedSize: bed.size, dip: [bed.dipX, bed.dipY], bend: bed.bend,
      snow: p.snow === false ? -1e9 : snow.depth, line: snow.line, climb: snow.climb, hold: snow.hold, shed: snow.shed, hollow: snow.hollow, patch: snow.patch, patchSize: snow.size, vein: Math.max(0, Math.min(1, snow.vein)), flute: snow.flute, fluteSize: snow.fluteSize, level: Math.max(0, Math.min(1, snow.level)), from: p.near ?? [0, 0, 0], strokes: strokesOf(p),
      crack: crack.depth, crackSize: crack.size, crackLong: crack.long, zones: Float64Array.from(zones), seed: p.seed,
    }
    const t = terrain().buildTerrain(s, { min: a[0], max: a[1], ...(drawn ? { outline: Float64Array.from(given.flat()) } : {}), ...(p.near ? { near: p.near as Vec3 } : {}), faces: p.faces, finest: p.finest, ...(p.floor !== undefined ? { floor: p.floor } : {}), hidden: p.hidden }, p.snow === false ? 0 : snow.dust)
    if (!t.mesh.nf) bad("floor", "Todo el terreno queda por debajo de `floor` o fuera de su contorno: no hay nada que hacer.")
    if (p.material) tx.material(p.material)
    const o = tx.add({ name: p.name ?? "terreno", mesh: t.mesh, materials: p.material ? [p.material] : [], smooth: 180, marks: { FV: t.mesh.FV, of: { ...(p.snow === false ? {} : { nieve: t.snow }), ...(t.crack ? { grieta: t.crack } : {}) } } })
    if (t.off > 0.02 * Math.max(50, tall)) tx.warnings.push(`Alguna cresta se queda a ${r3(t.off)} m de su altura: otra más alta pasa por encima, o la suya cae con más pendiente que sus laderas (\`slope\`).`)
    tx.focus(o.id)
    const box = worldBox(tx.state, o)
    let white = 0
    for (const v of t.snow) if (v > 0.5) white++
    return { id: o.id, triangles: t.mesh.FV.length - 2 * t.mesh.nf, size: rv(boxSize(box)), center: rv(boxCenter(box)), detail: p.near ? `un cuadro cada ${r3(t.grain * 1000)} m a un kilómetro` : `${r3(t.grain)} m`, ...(p.snow === false ? {} : { snow: r3(white / t.snow.length), marks: ["nieve"] }) }
  },
})
