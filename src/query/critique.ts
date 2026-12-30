// La crítica de una imagen antes de gastar un render: qué la delata como hecha por ordenador, cuánto de la imagen ocupa y qué
// orden lo arregla. No da una nota: cada apunte es algo que se puede medir en lo que se ve por esa cámara.

import { type Vec3, boxCenter, boxSize, m4, r3, v3 } from "../math/vec.ts"
import { type Material, type Obj, type State, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { type Eye, aspectOf, eyeOf, onImage, portrayed } from "../core/eye.ts"
import { idRanges } from "../core/families.ts"
import { type LightDef, irradianceOnAxis } from "../core/scene.ts"
import type { Item, sightOf } from "../look/render.ts"
import { extreme } from "../mesh/extremes.ts"
import { slotMaterials, textureSummary } from "../tex/prepare.ts"
import { lazily } from "../core/lazy.ts"

const raster = lazily(import.meta.url)<typeof import("../look/raster.ts")>("../look/raster.ts")
const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const contact = lazily(import.meta.url)<typeof import("./contact.ts")>("./contact.ts")

export type Note = {
  what: string
  /** Porcentaje de la imagen que ocupa lo que lo tiene. */
  share: number
  objects?: string[]
  why: string
  do?: Record<string, unknown>[]
}
/** Lo que se ha visto de un objeto: sus píxeles por ranura de material, sus cantos sin matar y a qué distancia está. */
type Shown = { it: Item; pixels: number; slots: Map<number, number>; edges: number; room: number[]; away: number }

const LONG = 720
/** Lo que se ve de menos de esto (de la imagen) no delata a nadie. */
const TINY = 0.001
const pct = (n: number) => Math.round(n * 1000) / 10
const linear = (hex: string): Vec3 => [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }) as Vec3
const hex = (c: Vec3) => `#${c.map((v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))).toString(16).padStart(2, "0")).join("")}`
const two = (n: number) => Number(n.toPrecision(2))

export function critique(state: State, camera: Obj): { notes: Note[]; subject: string; background: string } {
  const aspect = aspectOf(state, camera), W = aspect >= 1 ? LONG : Math.round(LONG * aspect), H = aspect >= 1 ? Math.round(LONG / aspect) : LONG
  const eye = eyeOf(state, camera, aspect), sight = render().sightOf(render().setStage(state, { mode: "shaded" }), eye, W, H, true), shown = whatShows(sight, W, H), all = W * H
  const seen = shown.filter((s) => s.pixels > TINY * all), part = (list: Shown[]) => list.reduce((n, s) => n + s.pixels, 0) / all
  const about = (list: Shown[]) => ({ share: pct(part(list)), objects: idRanges(list.map((s) => s.it.obj.id)) })
  const subjects = new Set(portrayed(state).map((o) => o.id)), subject = part(shown.filter((s) => subjects.has(s.it.obj.id)))
  const notes: Note[] = [
    ...(subject < 0.08 ? [{ what: subject < TINY ? "sin sujeto" : "sujeto perdido", share: pct(1 - subject), why: `Lo que se retrata ocupa el ${pct(subject)} % de la imagen${subject < TINY ? ": esta cámara no lo ve" : ""}. Encuádralo con camera.frame.` }] : []),
    ...sharpEdges(state, seen, eye, W, about), ...plainMaterials(state, seen, all), ...impossibleColors(state, seen, all),
    ...clones(state, seen, about), ...lighting(state, eye, seen, subject), ...cropped(state, eye, seen.filter((s) => subjects.has(s.it.obj.id)), all, about),
    ...palette(state, sight, shown, subjects, W, H, all), ...repeating(state, seen, all), ...hovering(state, seen, eye, W, about), ...fighting(sight, all),
  ]
  return { notes: notes.sort((a, b) => b.share - a.share), subject: `${pct(subject)} %`, background: `${pct(1 - part(shown))} %` }
}

/** Dos cosas con una cara en el mismo sitio: en cada punto gana una distinta y se ve rayado. */
const fighting = ({ seen, items }: ReturnType<typeof sightOf>, all: number): Note[] =>
  render().clashesIn(items, seen).slice(0, 6).map((c) => {
    const { small, big, op } = render().clashFix(c)
    return { what: "caras en el mismo sitio", share: pct((c.pixels * 4) / all), objects: [small.obj.id, big.obj.id], why: `"${small.obj.id}" y "${big.obj.id}" tienen una cara en el mismo plano: en cada punto se ve una distinta, a rayas. Saca una un milímetro, o hazla sobresalir de verdad.`, do: [op] }
  })

function whatShows({ seen: { who, tri }, items, distance }: ReturnType<typeof sightOf>, W: number, H: number): Shown[] {
  const out = items.map((it): Shown => ({ it, pixels: 0, slots: new Map(), edges: 0, room: [], away: 0 }))
  const verdicts = items.map(() => new Map<number, number>())
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, id = who[i]
    if (!id) continue
    const s = out[id - 1], t = s.it.tri, own = tri[i] % raster().BACK, slot = t.triMaterial[own]
    s.pixels++
    s.away += distance(i)
    s.slots.set(slot, (s.slots.get(slot) ?? 0) + 1)
    for (const j of [x + 1 < W ? i + 1 : -1, y + 1 < H ? i + W : -1]) {
      if (j < 0 || who[j] !== id) continue
      const a = t.triFace[own], b = t.triFace[tri[j] % raster().BACK]
      const room = a === b ? 0 : sharpRoom(s.it, a, b, verdicts[id - 1])
      if (room) s.edges++, s.room.push(room)
    }
  }
  for (const s of out) s.away /= s.pixels || 1
  return out
}

/**
 * Si esas dos caras se juntan en una esquina viva que sobresale (más de 50° de una a otra, sin nada en medio: un bisel de dos tramos deja 45°), cuánto sitio
 * hay para matarla: el fondo de la cara más estrecha, en metros. Si no, 0.
 */
function sharpRoom({ mesh, world: w }: Item, a: number, b: number, known: Map<number, number>): number {
  const key = Math.min(a, b) * mesh.nf + Math.max(a, b), hit = known.get(key)
  if (hit !== undefined) return hit
  const va = mesh.face(a), shared = mesh.face(b).filter((v) => va.includes(v)), n = mesh.faceNormal(a), m = mesh.faceNormal(b)
  let room = 0
  if (shared.length >= 2 && v3.dot(n, m) < Math.cos((50 * Math.PI) / 180) && v3.dot(v3.sub(mesh.faceCenter(b), mesh.faceCenter(a)), n) < 0)
    room = (Math.min(mesh.faceArea(a), mesh.faceArea(b)) / (v3.dist(mesh.vert(shared[0]), mesh.vert(shared[1])) || Infinity)) * Math.hypot(w[0], w[1], w[2])
  known.set(key, room)
  return room
}

type About = (list: Shown[]) => { share: number; objects: string[] }

/** En el mundo no hay cantos perfectos: el que no coge un hilo de luz parece de cartón. */
function sharpEdges(state: State, seen: Shown[], eye: Eye, W: number, about: About): Note[] {
  const list: Shown[] = [], fixes = new Map<number, string[]>()
  for (const s of seen.toSorted((a, b) => b.edges - a.edges)) {
    if (s.edges < W / 25) break
    // Un píxel de ancho en esta imagen, sin pasar de lo que cabe ni de lo que se le hace a una pieza de verdad
    const pixel = (2 * eye.tanX * (eye.ortho ? 1 : s.away)) / W, room = s.room.sort((a, b) => a - b)[s.room.length >> 2], width = Math.min(Math.max(pixel, 0.0004), room * 0.3, 0.005)
    // El dobladillo de una tela, el canto de una hoja: tan finos que ni biselados se notaría
    if (width < pixel * 0.3) continue
    list.push(s)
    fixes.set(two(width), [...(fixes.get(two(width)) ?? []), s.it.obj.id])
  }
  if (!list.length) return []
  return [{
    what: "cantos vivos", ...about(list),
    why: "Aristas sin matar: ninguna coge el hilo de luz que tienen las de verdad.",
    do: [...fixes].slice(0, 6).map(([width, ids]) => ({ op: "modifier.add", target: ids.length > 1 ? ids : ids[0], type: "bevel", width, segments: 2 })),
  }]
}

/** Los materiales de lo que se ve, con sus objetos y sus píxeles. */
function materialsSeen(state: State, seen: Shown[]) {
  const out = new Map<Material, { pixels: number; ids: Set<string>; size: number; looks: string }>()
  for (const s of seen) {
    const mats = slotMaterials(state, s.it.obj)
    for (const [slot, pixels] of s.slots) {
      const m = mats[slot] ?? mats[0], e = out.get(m) ?? { pixels: 0, ids: new Set(), size: 0, looks: m.layers?.length ? textureSummary(state, s.it.obj).slots[slot]?.color ?? m.color : m.color }
      e.pixels += pixels
      e.ids.add(s.it.obj.id)
      e.size = Math.max(e.size, ...boxSize(worldBox(state, s.it.obj)))
      out.set(m, e)
    }
  }
  return out
}

/**
 * Una superficie grande con el mismo color y el mismo brillo en todas partes no existe. El remedio es ruido continuo: con
 * `coverage` saldrían manchas de bordes marcados, que delatan más que lo liso.
 */
function plainMaterials(state: State, seen: Shown[], all: number): Note[] {
  const notes: Note[] = []
  for (const [m, { pixels, ids, size }] of materialsSeen(state, seen)) {
    if (pixels < 0.02 * all || m.layers?.length || (m.transmission ?? 0) > 0.5 || m.emissiveStrength > 0) continue
    const unpainted = m.id === "default"
    notes.push({
      what: unpainted ? "sin material" : "material liso", share: pct(pixels / all), objects: idRanges(ids),
      why: unpainted ? "Se ven con la arcilla de fábrica." : `"${m.id}" tiene el mismo color y el mismo brillo en todas partes.`,
      ...(unpainted ? {} : { do: [{ op: "layer.add", material: m.id, name: "desigual", set: { roughness: r3(m.roughness > 0.5 ? m.roughness - 0.2 : m.roughness + 0.2) }, mask: { noise: { size: two(size / 4), octaves: 5 } } }] }),
    })
  }
  return notes
}

/** Un color como lo ve el ojo: claridad (0 a 100) y dos ejes, verde–rojo y azul–amarillo. */
function labOf(color: string): Vec3 {
  const [r, g, b] = linear(color), f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116), x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
/** El camino de vuelta, sin salirse de lo que cabe. */
function colorOf([L, a, b]: Vec3): string {
  const y = (L + 16) / 116, g = (t: number): number => (t > 0.2069 ? t ** 3 : (t - 16 / 116) / 7.787), X = 0.9505 * g(y + a / 500), Y = g(y), Z = 1.089 * g(y - b / 200)
  return hex([3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z])
}
/**
 * El color del conjunto, sin contar la luz: si lo que se retrata se confunde con lo que tiene detrás, si no hay claros ni oscuros, y si hay
 * demasiados colores vivos peleándose por la mirada.
 */
function palette(state: State, { seen: { who, tri }, items }: ReturnType<typeof sightOf>, shown: Shown[], subjects: ReadonlySet<string>, W: number, H: number, all: number): Note[] {
  const looks = new Map<Material, string>(), colors = shown.map((s) => { const mats = slotMaterials(state, s.it.obj); return new Map([...s.slots.keys()].map((slot): [number, { m: Material; lab: Vec3 }] => { const m = mats[slot] ?? mats[0]; let c = looks.get(m); if (c === undefined) looks.set(m, (c = m.layers?.length ? textureSummary(state, s.it.obj).slots[slot]?.color ?? m.color : m.color)); return [slot, { m, lab: labOf(c) }] })) })
  const at = (i: number): { m: Material; lab: Vec3 } | null => { const id = who[i]; if (!id) return null; const t = items[id - 1].tri, e = colors[id - 1].get(t.triMaterial[tri[i] % raster().BACK]) ?? null; return e && ((e.m.transmission ?? 0) > 0.5 || e.m.emissiveStrength > 0) ? null : e }
  const mine = (i: number): boolean => !!who[i] && subjects.has(items[who[i] - 1].obj.id), bg = state.scene.background, back = typeof bg === "string" && bg.startsWith("#") ? labOf(bg) : null, notes: Note[] = []
  // ---- la silueta: a un lado, el sujeto; al otro, lo que tiene detrás
  let edge = 0, lost = 0
  const near = new Map<Material, { n: number; lab: Vec3; own: Vec3 }>()
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (const j of [x + 1 < W ? y * W + x + 1 : -1, y + 1 < H ? (y + 1) * W + x : -1]) {
    const i = y * W + x
    if (j < 0 || mine(i) === mine(j)) continue
    const own = at(mine(i) ? i : j), other = who[mine(i) ? j : i] ? at(mine(i) ? j : i) : null, behind = other?.lab ?? (who[mine(i) ? j : i] ? null : back)
    if (!own || !behind) continue
    edge++
    if (v3.dist(own.lab, behind) >= 11) continue
    lost++
    if (other) { const e = near.get(other.m) ?? { n: 0, lab: other.lab, own: own.lab }; e.n++; near.set(other.m, e) }
  }
  const pixels = shown.filter((s) => subjects.has(s.it.obj.id)).reduce((n, s) => n + s.pixels, 0)
  if (edge > 80 && lost > 0.65 * edge) {
    const [m, e] = [...near].sort((a, b) => b[1].n - a[1].n)[0] ?? []
    // Se aparta el fondo, no el sujeto: hacia donde más sitio tenga
    const L = e ? (e.own[0] > 50 ? Math.max(12, e.own[0] - 32) : Math.min(90, e.own[0] + 32)) : 0
    notes.push({
      what: "se confunde con el fondo", share: pct(pixels / all), objects: idRanges(shown.filter((s) => s.pixels && subjects.has(s.it.obj.id)).map((s) => s.it.obj.id)),
      why: `En el ${Math.round((100 * lost) / edge)} % de su silueta tiene casi el mismo color que lo de detrás${m ? ` ("${m.id}")` : " (el fondo de la escena)"}: solo la luz los separa. Aclara u oscurece uno de los dos.`,
      ...(m && e && m.id !== "default" && !m.layers?.length ? { do: [{ op: "material.update", id: m.id, color: colorOf([L, e.lab[1], e.lab[2]]) }] } : {}),
    })
  }
  // ---- el reparto de claros y oscuros, y de colores vivos
  const list = shown.flatMap((s, k) => [...s.slots].map(([slot, n]) => ({ n, ...colors[k].get(slot)! }))).filter((e) => !((e.m.transmission ?? 0) > 0.5) && !(e.m.emissiveStrength > 0)).sort((a, b) => a.lab[0] - b.lab[0]), sum = list.reduce((n, e) => n + e.n, 0)
  if (sum < 0.25 * all) return notes
  const level = (u: number): number => { let n = 0; for (const e of list) if ((n += e.n) >= u * sum) return e.lab[0]; return list[list.length - 1].lab[0] }, low = level(0.08), high = level(0.92)
  if (new Set(list.map((e) => e.m)).size > 2 && high - low < 14) notes.push({ what: "sin claros ni oscuros", share: pct(sum / all), why: `Todos los colores son igual de claros (de ${Math.round(low)} a ${Math.round(high)} sobre 100): en blanco y negro sería una mancha. Pon algo oscuro y algo claro, y que el mayor contraste caiga en lo que se retrata.` })
  const vivid = new Map<number, { n: number; mats: Map<Material, { n: number; lab: Vec3 }> }>()
  for (const { n, m, lab } of list) {
    const chroma = Math.hypot(lab[1], lab[2])
    if (chroma < 42) continue
    // Los colores vivos, por familias de 40 grados
    const hue = Math.floor((((Math.atan2(lab[2], lab[1]) * 180) / Math.PI + 380) % 360) / 40), e = vivid.get(hue) ?? { n: 0, mats: new Map() }, own = e.mats.get(m) ?? { n: 0, lab }
    e.n += n
    own.n += n
    e.mats.set(m, own)
    vivid.set(hue, e)
  }
  const loud = [...vivid.values()].filter((e) => e.n > 0.025 * all).sort((a, b) => b.n - a.n)
  if (loud.length > 3) {
    const extra = loud.slice(2).flatMap((e) => [...e.mats]).filter(([m]) => !m.layers?.length)
    notes.push({
      what: "colores que se pelean", share: pct(loud.reduce((n, e) => n + e.n, 0) / all), why: `Hay ${loud.length} colores muy vivos y distintos a la vez: ninguno manda. Deja uno o dos y apaga los demás.`,
      ...(extra.length ? { do: extra.map(([m, { lab }]) => ({ op: "material.update", id: m.id, color: colorOf([lab[0], lab[1] * 0.45, lab[2] * 0.45]) })) } : {}),
    })
  }
  return notes
}

/** Blancos, negros y colores puros que no refleja ninguna superficie: matan la luz que rebota. */
function impossibleColors(state: State, seen: Shown[], all: number): Note[] {
  const notes: Note[] = []
  for (const [m, { pixels, ids, looks }] of materialsSeen(state, seen)) {
    if (pixels < 0.01 * all || m.id === "default" || m.emissiveStrength > 0 || (m.transmission ?? 0) > 0.5 || m.metallic > 0.5) continue
    const c = linear(looks), top = Math.max(...c), low = Math.min(...c)
    const [why, better] = low > 0.85 ? ["refleja más luz que la nieve", c.map((v) => (v * 0.8) / top)]
      : top < 0.008 ? ["es más negro que el carbón", c.map((v) => v + 0.02)]
        : top > 0.6 && low < 0.004 ? ["es un color de pantalla: ningún tinte es tan puro", c.map((v) => v * 0.85 + 0.03)] : [null, null]
    if (why) notes.push({ what: "color imposible", share: pct(pixels / all), objects: idRanges(ids), why: `"${m.id}" (${looks}) ${why}.`, ...(m.layers?.some((l) => l.set.color !== undefined || l.set.photo) ? {} : { do: [{ op: "material.update", id: m.id, color: hex(better as Vec3) }] }) })
  }
  return notes
}

/** ¿Se ve igual aunque se gire sobre su eje vertical? (una copa, una bola): girarla no cambia nada. */
function round({ mesh: { P } }: Item): boolean {
  const reach = Array.from({ length: 12 }, (_, k) => { const a = (k * Math.PI) / 6, u = Math.cos(a), v = Math.sin(a), i = extreme(P, u, v, 0), j = extreme(P, -u, -v, 0); return u * (P[i] - P[j]) + v * (P[i + 1] - P[j + 1]) })
  return Math.max(...reach) < 1.02 * Math.min(...reach)
}

/** Varias copias sueltas con la misma postura exacta: nadie deja así las cosas. */
function clones(state: State, seen: Shown[], about: About): Note[] {
  const groups = new Map<string, Shown[]>(), shapes = new Map<object, number>()
  for (const s of seen) {
    const { world: w, tri, obj } = s.it
    if (obj.parent !== null || round(s.it)) continue
    if (!shapes.has(tri)) shapes.set(tri, shapes.size)
    const turn = [0, 4, 8].flatMap((k) => { const l = Math.hypot(w[k], w[k + 1], w[k + 2]) || 1; return [w[k] / l, w[k + 1] / l, w[k + 2] / l].map((v) => Math.round(v * 200)) })
    const key = `${shapes.get(tri)}|${obj.materials.join()}|${turn.map((v) => v + 0).join()}`
    groups.set(key, [...(groups.get(key) ?? []), s])
  }
  return [...groups.values()].filter((g) => g.length >= 3).map((g) => ({
    what: "copias calcadas", ...about(g),
    why: `${g.length} copias en la misma postura exacta. Si son cosas sueltas, gíralas un poco y dale a cada una su tono; si van fijas (baldosas, barrotes), no hagas caso.`,
    do: [
      ...g.slice(1, 7).map((s, k) => ({ op: "object.transform", target: s.it.obj.id, rotate: [0, 0, [4, -3, 7, -6, 2, -5][k]] })),
      // Un material que no lleva piezas es el mismo dibujo y el mismo color en todas
      ...[...new Set(g[0].it.obj.materials)].filter((id) => { const m = state.materials.get(id); return m && !m.pieces && !m.transmission && m.metallic < 0.5 }).slice(0, 2).map((id) => ({ op: "material.update", id, pieces: { by: "object", vary: 0.15 } })),
    ],
  }))
}

/** La luz: de frente aplana, y una fuente sin tamaño da sombras recortadas a cuchillo. */
function lighting(state: State, eye: Eye, seen: Shown[], subject: number): Note[] {
  const lights = [...state.objects.values()].filter((o) => o.kind === "light" && o.light && isShown(state, o))
  if (!lights.length || !seen.length) return []
  const big = seen.reduce((a, b) => (b.pixels > a.pixels ? b : a)), aim = boxCenter(worldBox(state, big.it.obj)), toEye = v3.norm(v3.sub(eye.eye, aim))
  const list = lights.map((o) => {
    const w = worldMatrix(state, o), l = o.light as LightDef, at: Vec3 = [w[12], w[13], w[14]], away = l.type === "sun" ? 1 : v3.dist(at, aim)
    const toLight = l.type === "sun" ? v3.norm([w[8], w[9], w[10]]) : v3.norm(v3.sub(at, aim))
    return { o, l, away, toLight, power: irradianceOnAxis(l, away) }
  }), total = list.reduce((s, x) => s + x.power, 0) || 1, main = list.reduce((a, b) => (b.power > a.power ? b : a)), notes: Note[] = []
  const front = v3.dot(main.toLight, toEye)
  if (main.power > 0.6 * total && front > Math.cos((20 * Math.PI) / 180))
    notes.push({ what: "luz de frente", share: pct(subject), objects: [main.o.id], why: `La luz que manda viene de donde está la cámara (a ${Math.round((Math.acos(Math.min(1, front)) * 180) / Math.PI)}°): sin sombras a la vista, todo queda plano. Llévala a un lado, entre 35° y 70°.` })
  if ((main.l.type === "point" || main.l.type === "spot") && main.l.shadow && main.l.radius < main.away * 0.01)
    notes.push({ what: "sombras a cuchillo", share: pct(subject * (main.power / total)), objects: [main.o.id], why: "La luz que manda no tiene casi tamaño: el borde de sus sombras sale recortado.", do: [{ op: "light.update", id: main.o.id, radius: two(main.away * 0.05) }] })
  return notes
}


/** Lo que el borde de la imagen corta por muy poco parece un descuido: o entra entero o se corta de verdad. */
function cropped(state: State, eye: Eye, seen: Shown[], all: number, about: About): Note[] {
  const notes: Note[] = []
  for (const s of seen) {
    if (s.pixels < 0.01 * all) continue
    const { min, max } = worldBox(state, s.it.obj), at = Array.from({ length: 8 }, (_, k) => onImage(eye, [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]))
    if (at.some((p) => p[2] <= 0) || at.every((p) => p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 1)) continue
    const { mesh: { P }, world } = s.it
    at.length = 0
    for (let i = 0; i < P.length; i += 3) at.push(onImage(eye, m4.point(world, [P[i], P[i + 1], P[i + 2]])))
    for (const [axis, sides] of [[0, ["la izquierda", "la derecha"]], [1, ["arriba", "abajo"]]] as const) {
      const lo = at.reduce((v, p) => Math.min(v, p[axis]), Infinity), hi = at.reduce((v, p) => Math.max(v, p[axis]), -Infinity), out = [-lo, hi - 1]
      for (const k of [0, 1]) if (out[k] > 0.002 && out[k] / (hi - lo) < 0.12)
        notes.push({ what: "cortado por poco", ...about([s]), why: `A "${s.it.obj.id}" le falta un ${pct(out[k] / (hi - lo))} % por ${sides[k]}: abre el encuadre o córtalo de verdad.` })
    }
  }
  return notes
}

/** Una foto que se repite muchas veces a la vista enseña su dibujo como un papel pintado. */
function repeating(state: State, seen: Shown[], all: number): Note[] {
  const notes: Note[] = []
  for (const [m, { pixels, ids, size }] of materialsSeen(state, seen)) for (const l of m.layers ?? []) {
    const f = l.set.photo
    if (!f || f.place || f.project === "uv" || (f.repeat ?? "tile") === "random" || f.repeat === "clamp" || pixels < 0.03 * all) continue
    const times = size / Math.min(...f.size)
    if (times < 5) continue
    notes.push({ what: "foto repetida", share: pct(pixels / all), objects: idRanges(ids), why: `La foto de "${m.id}" se repite unas ${Math.round(times)} veces de punta a punta.`, do: [{ op: "layer.update", material: m.id, layer: l.name, set: { photo: { repeat: "random" } } }] })
  }
  return notes
}

/** Lo que no toca nada: o le falta apoyo o le falta de dónde cuelga. */
function hovering(state: State, seen: Shown[], eye: Eye, W: number, about: About): Note[] {
  const objs = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && isShown(state, o))
  return contact().adrift(state, objs, state.scene.floorHeight ?? 0).flatMap(({ ids, lead, to, gap }) => {
    const list = seen.filter((s) => ids.includes(s.it.obj.id))
    // Un hueco que en la imagen no llega a un píxel no se ve
    if (!list.length || gap.distance < (0.7 * 2 * eye.tanX * (eye.ortho ? 1 : Math.min(...list.map((s) => s.away)))) / W) return []
    const size = Math.max(...ids.map((id) => Math.max(...boxSize(worldBox(state, state.objects.get(id)!))))), d = gap.distance, far = d < 0.01 ? `${two(d * 1000)} mm` : `${two(d)} m`
    const roots = ids.filter((id) => state.objects.get(id)!.parent === null)
    // Un hueco pequeño es un descuido: se acerca justo por donde menos falta, un pelo de más para que toque
    const move = v3.scale(v3.sub(gap.b, gap.a), 1 + 0.0005 / (d || 1)).map((v) => Math.round(v * 1e5) / 1e5)
    return [{
      what: "flota", ...about(list), why: `${ids.length > 1 ? `Se tocan entre sí, pero no se apoyan en nada: "${lead}" es quien más cerca está, y ` : "No se apoya en nada: "}lo más cercano es ${to === "suelo" ? "el suelo" : `"${to}"`}, a ${far}. ${d < size * 0.15 ? "Acércalo." : "Si cuelga, le falta de dónde; si no, déjalo caer con object.drop."}`,
      ...(d < size * 0.15 && roots.length === ids.length && ids.length <= 40 ? { do: [{ op: "object.transform", target: ids.length > 1 ? ids : ids[0], move }] } : {}),
    }]
  })
}
