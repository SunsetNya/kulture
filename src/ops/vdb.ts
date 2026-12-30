// Humo, fuego y nubes que vienen de otro programa, en OpenVDB; y sacar una malla de cualquier cosa que flote.

import { readFileSync, readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { type Mat4, type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { worldBox, worldMatrix } from "../core/doc.ts"
import { type GasFilm, filmed, frameOf } from "../gas/film.ts"
import { GAS } from "../gas/looks.ts"
import { type VdbGrid, readVDB } from "../io/vdb.ts"
import { findModel } from "../tex/photos.ts"
import { netOf } from "../mesh/nets.ts"
import { bakeVolume } from "../volume/recipe.ts"
import { colorProps, glowOf, spot } from "./volume.ts"

const SMOKE = /dens|smoke|soot|fog|cloud/i, HEAT = /temp|heat|flame|fire|burn|fuel/i, MOST_FRAMES = 1500

/** El archivo, y los que van detrás de él si son una película: humo_0001.vdb, humo_0002.vdb… */
function files(file: string, one: boolean): { files: string[]; name: string } {
  const found = findModel(file, [".vdb"]), base = basename(found.file), m = /^(.*?)(\d+)\.vdb$/i.exec(base)
  if (one || !m) return { files: [found.file], name: found.name }
  const dir = dirname(found.file), list = readdirSync(dir).flatMap((f) => { const x = /^(.*?)(\d+)\.vdb$/i.exec(f); return x && x[1] === m[1] ? [[Number(x[2]), f] as const] : [] }).sort((a, b) => a[0] - b[0]).filter(([n]) => n >= Number(m[2]))
  if (list.length > MOST_FRAMES) throw new KultureError("too_heavy", `Son ${list.length} archivos.`, { path: "file", hint: `Como mucho ${MOST_FRAMES}.` })
  return { files: list.map(([, f]) => join(dir, f)), name: (m[1].replace(/[_.\- ]+$/, "") || found.name) }
}
function open(file: string): VdbGrid[] {
  const name = basename(file)
  let grids: VdbGrid[]
  try { grids = readVDB(readFileSync(file)) } catch (e) { throw new KultureError("bad_params", `"${name}" no se puede leer: ${(e as Error).message}.`, { path: "file" }) }
  if (!grids.some((g) => g.data.length)) throw new KultureError("no_effect", `"${name}" no lleva nada: ${grids.length ? "sus rejillas están vacías" : "ninguna de sus rejillas es de números sueltos"}.`, { path: "file" })
  return grids
}

defineOp({
  name: "volume.load",
  label: "Abrir humo o nubes",
  summary: "Mete en la escena un humo, un fuego o una nube de OpenVDB (.vdb): los de Blender, Houdini o un banco de recursos. Si el nombre acaba en un número y detrás hay más (humo_0001.vdb, humo_0002.vdb…), entra la película entera. Tapa lo que dicen sus números; después se cambia con volume.update. Si lo que trae es una superficie (level set), sale una malla.",
  params: {
    file: S.str("El archivo, en proyectos/ (humo/humo_0001.vdb)."),
    name: S.str("Nombre; su id sale de aquí.", { optional: true }),
    at: S.any("Centro de su base [x, y, z], o el id de un objeto: se pone encima. Por defecto, donde diga el archivo.", { optional: true, names: "object" }),
    size: S.num("Lo que mide su lado mayor, en metros. Por defecto, lo que diga el archivo.", { optional: true, min: 1e-6 }),
    up: S.enum(["y", "z"], "Qué eje va hacia arriba en el archivo: z en los de Blender, y en los de Houdini.", { default: "z" }),
    still: S.bool("Solo ese archivo, aunque haya más numerados detrás.", { default: false }),
    start: S.num("En qué segundo empieza la película.", { default: 0, min: 0 }),
    fps: S.num("Cuántos archivos por segundo.", { default: 24, min: 1, max: 240 }),
    loop: S.bool("Al acabar vuelve a empezar.", { default: false }),
    detail: S.int("Casillas en su lado mayor, como mucho.", { default: 256, min: 16, max: 640 }),
    ...colorProps,
  },
  examples: [{ file: "humo/humo_0001.vdb", name: "humo" }, { file: "nubes/cumulo.vdb", size: 40, at: [0, 80, 30], opacity: 0.9999 }],
  run(tx, p) {
    outside()
    const { files: list, name } = files(p.file, p.still), first = open(list[0]), label = p.name ?? name
    const turn: Mat4 = p.up === "y" ? m4.rotationEuler([90, 0, 0]) : m4.identity(), smoke = first.find((g) => SMOKE.test(g.name) && g.data.length && g.kind !== "level set") ?? first.find((g) => g.data.length && g.kind !== "level set" && !HEAT.test(g.name)), heat = first.find((g) => HEAT.test(g.name) && g.data.length && g.kind !== "level set" && g !== smoke), lead = smoke ?? heat
    if (!lead) return surface(tx, first.find((g) => g.data.length)!, turn, label, p)
    // Todos en la misma caja: la que hace falta para la película entera. Se leen dos veces y no se guardan: enteros no cabrían
    const pick = (l: readonly VdbGrid[]): VdbGrid[] => l.filter((g) => g.data.length && (g.name === smoke?.name || g.name === heat?.name)), lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity], top = { smoke: 0, heat: 0 }
    list.forEach((f, i) => { for (const g of pick(i ? open(f) : first)) { for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], g.lo[c])), (hi[c] = Math.max(hi[c], g.lo[c] + g.n[c])); let m = 0; for (const v of g.data) if (v > m) m = v; if (g.name === smoke?.name) top.smoke = Math.max(top.smoke, m); else top.heat = Math.max(top.heat, m) } })
    if (!(top.smoke > 0 || top.heat > 0)) throw new KultureError("no_effect", `"${basename(list[0])}" no lleva humo ni calor: todo vale 0.`, { path: "file" })
    const n = hi.map((v, c) => v - lo[c]) as Vec3, few = Math.max(1, Math.max(...n) / p.detail, Math.cbrt((n[0] * n[1] * n[2]) / 12e6)), cells = n.map((v) => Math.max(1, Math.ceil(v / few - 1e-9))) as Vec3, count = cells[0] * cells[1] * cells[2], step = n.map((v, c) => v / cells[c])
    const frames = list.map((f, i) => {
      const smokes = new Float32Array(count), heats = heat ? new Float32Array(count) : null
      for (const g of pick(i ? open(f) : first)) {
        const to = g.name === smoke?.name ? smokes : heats!, [gx, gy, gz] = g.n, k = 1 / (step[0] * step[1] * step[2])
        for (let x = 0, q = 0; x < gx; x++) { const a = Math.min(cells[0] - 1, Math.floor((g.lo[0] - lo[0] + x) / step[0])); for (let y = 0; y < gy; y++) { const b = Math.min(cells[1] - 1, Math.floor((g.lo[1] - lo[1] + y) / step[1])); for (let z = 0; z < gz; z++, q++) { const v = g.data[q]; if (v > 0) to[a + cells[0] * (b + cells[1] * Math.min(cells[2] - 1, Math.floor((g.lo[2] - lo[2] + z) / step[2])))] += v * k } } }
      }
      return { smokes, heats }
    })
    const max = Math.max(1e-12, ...frames.map((f) => { let m = 0; for (const v of f.smokes) if (v > m) m = v; return m })), hot = Math.max(1e-12, ...frames.map((f) => { let m = 0; for (const v of f.heats ?? []) if (v > m) m = v; return m }))
    const raws = frames.map(({ smokes, heats }) => { const raw = new Uint8Array(2 * count); for (let i = 0; i < count; i++) { raw[2 * i] = Math.round(255 * Math.sqrt(smokes[i] / max)); if (heats) raw[2 * i + 1] = Math.min(255, Math.round((115 * heats[i]) / hot)) } return raw })
    // Dónde y de qué tamaño: el archivo dice cuánto mide una casilla y dónde cae
    const M = m4.mul(turn, lead.matrix), { r, s } = m4.decompose(M), cell = s.map((v) => Math.abs(v)) as Vec3, own = n.map((v, c) => v * cell[c]) as Vec3, grow = p.size === undefined ? 1 : p.size / Math.max(...own), size = own.map((v) => v * grow) as Vec3, foot = m4.point(M, [lo[0] + n[0] / 2 - 0.5, lo[1] + n[1] / 2 - 0.5, lo[2] - 0.5])
    // Lo que tapa: la densidad del archivo es lo que se come cada metro. Se mide en su parte espesa, para poder cambiarlo después con `opacity`
    let best = 0, most = -1
    const sums = frames.map(({ smokes, heats }, i) => { const col = new Float64Array(cells[0] * cells[2]); let all = 0; for (let z = 0, q = 0; z < cells[2]; z++) for (let y = 0; y < cells[1]; y++) for (let x = 0; x < cells[0]; x++, q++) { col[x + cells[0] * z] += smokes[q] / max; all += smokes[q] / max + (heats ? heats[q] / hot : 0) } if (all > most) (most = all), (best = i); return col })
    const thick = [...sums[best]].filter((v) => v > 0).sort((a, b) => a - b), deep = smoke && thick.length ? Math.max(1e-6, (thick[Math.floor(0.8 * (thick.length - 1))] * size[1]) / cells[1]) : 0, look = heat ? GAS.fire.look : GAS.smoke.look
    const film: GasFilm = { start: p.start, fps: p.fps, loop: p.loop, cells, deep, span: 0.32 * Math.max(...size), best, ...filmed(raws, cells, !!heat) }
    const o = tx.add({ name: label, t: p.at === undefined ? foot : spot(tx, p.at), ...(r.some((v) => Math.abs(v) > 1e-6) ? { r } : {}), volume: { shape: "gas", size, opacity: p.opacity ?? (deep ? Math.min(0.99999, 1 - Math.exp((-max * deep) / grow)) : 0), color: p.color ?? (heat ? look.color : "#d8dadd"), forward: p.forward ?? look.forward, glow: heat ? glowOf(p.glow, look.glow) : glowOf(p.glow, null), billow: 0, grain: 1, soft: 1, seed: 1, cells: Math.max(...cells), film } })
    tx.focus(o.id)
    const box = worldBox(tx.state, o), other = first.filter((g) => g !== smoke && g !== heat).map((g) => `"${g.name}"`)
    if (other.length) tx.warnings.push(`De "${basename(list[0])}" se ha usado ${[smoke, heat].flatMap((g) => (g ? [`"${g.name}"`] : [])).join(" y ")}; no ${other.join(", ")}.`)
    return { id: o.id, size: rv(size), min: rv(box.min), max: rv(box.max), cells, ...(few > 1 ? { from: n } : {}), frames: list.length, ...(list.length > 1 ? { start: r3(p.start), end: r3(p.start + (list.length - 1) / p.fps) } : {}), opacity: r3(o.volume!.opacity), ...(heat ? { glows: true } : {}), megabytes: Math.round(film.data.length / 1e5) / 10 }
  },
})

/** Una rejilla que guarda distancias a una superficie: su malla. */
function surface(tx: Tx, g: VdbGrid, turn: Mat4, name: string, p: { at?: unknown; size?: number }): Record<string, unknown> {
  const [, ny, nz] = g.n, net = netOf(g.n, (x, y, z) => g.data[(x * ny + y) * nz + z], 0, "surface")
  if (!net) throw new KultureError("no_effect", `La superficie "${g.name}" está vacía.`, { path: "file" })
  let mesh = net.transformed(m4.mul(m4.mul(turn, g.matrix), m4.translation(g.lo)))
  const b = mesh.bbox(), long = Math.max(...v3.sub(b.max, b.min)), k = p.size === undefined ? 1 : p.size / long, foot: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]]
  mesh = mesh.transformed(m4.mul(m4.scaling([k, k, k]), m4.translation(v3.scale(foot, -1))))
  const o = tx.add({ name, mesh, smooth: 60, t: p.at === undefined ? foot : spot(tx, p.at) })
  tx.focus(o.id)
  return { id: o.id, verts: mesh.nv, faces: mesh.nf, size: rv(v3.scale(v3.sub(b.max, b.min), k)) }
}

defineOp({
  name: "volume.mesh",
  label: "Sacar la malla de una nube",
  summary: "De algo que flota (una nube, un humo simulado o abierto de un .vdb) saca una malla cerrada: la piel por donde su densidad pasa de `level`. Para esculpirla, imprimirla o llevarla a un juego. Si es una película, la del segundo `time`.",
  params: {
    target: S.ref("La nube o el humo."),
    level: S.num("Por dónde va la piel, de 0 (el último jirón) a 1 (lo más denso).", { default: 0.25, min: 0.001, max: 0.999 }),
    time: S.num("De una película, en qué segundo.", { optional: true, min: 0 }),
    material: S.mat("Material.", { optional: true }),
    name: S.str("Nombre de la malla.", { optional: true }),
  },
  examples: [{ target: "nube", level: 0.2 }, { target: "explosion", time: 1.2, name: "bola de humo" }],
  run(tx, p) {
    const o = tx.obj(p.target), v = o.volume
    if (!v) throw new KultureError("wrong_kind", `"${o.id}" no es humo, nube ni fuego.`, { path: "target", hint: "volume.create, volume.simulate o volume.load." })
    if (v.film && p.time === undefined && frameOf(v.film, v.film.best).smoke.length === 0) throw new KultureError("no_effect", `"${o.id}" no tiene humo.`, { path: "target" })
    const b = bakeVolume(p.time === undefined ? v : { ...v, now: p.time }), [nx, ny, nz] = b.cells, part = b.part ?? { lo: [0, 0, 0] as Vec3, size: [1, 1, 1] as Vec3 }, level = p.level
    const net = b.grid.length ? netOf(b.cells, (x, y, z) => level - (b.grid[x + nx * (y + ny * z)] / 255) ** 2, 0, "surface") : null
    if (!net) throw new KultureError("no_effect", `En "${o.id}" no hay nada tan denso como ${level}${p.time === undefined ? "" : ` en el segundo ${r3(p.time)}`}.`, { path: "level", hint: "Baja `level`." })
    // De casillas a metros del volumen: su caja va centrada en x e y, y apoyada en z
    const cell = [nx, ny, nz].map((n, c) => (part.size[c] * v.size[c]) / n), from = part.lo.map((l, c) => l * v.size[c] - (c < 2 ? v.size[c] / 2 : 0) + cell[c] / 2) as Vec3, W = worldMatrix(tx.state, o), whole = m4.mul(m4.mul(W, m4.translation(from)), m4.scaling(cell as unknown as Vec3)), at: Vec3 = [W[12], W[13], W[14]]
    const mesh = net.transformed(m4.mul(m4.translation(v3.scale(at, -1)), whole)), made = tx.add({ name: p.name ?? `${o.name} malla`, mesh, smooth: 60, t: at, ...(p.material ? { materials: [tx.material(p.material).id] } : {}) })
    tx.focus(made.id)
    const box = worldBox(tx.state, made)
    return { id: made.id, verts: mesh.nv, faces: mesh.nf, min: rv(box.min), max: rv(box.max) }
  },
})
