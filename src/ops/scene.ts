// Luces, cámaras y ajustes de la escena: lo que hace falta para la imagen final. Nadie escribe ángulos a mano:
// una luz o una cámara se coloca con `at` + `lookAt`, o por relación con un objetivo (desde qué lado y a qué
// altura, con el mismo convenio de ángulos que `look`). Las luces se pueden pedir por nivel («bien iluminado»)
// en vez de por vatios, que a ciegas no se aciertan.

import { DEFAULT_MOON, type Night } from "../render/night.ts"
import { createRequire } from "node:module"
import { joinSheet, readSheet } from "../draw/pens.ts"
import { lightTable } from "../light/files.ts"
import { GOBOS } from "../light/pattern.ts"
import { type Vec3, type Box, v3, m4, rv, r3, DEG, aimEuler, emptyBox, boxUnion, boxValid, boxCenter, boxSize } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S, normalizeColor } from "../core/schema.ts"
import { hang } from "../core/tree.ts"
import { type Obj, type State, isShown, sceneBox, worldBox, worldMatrix, evaluatedMesh } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import {
  type LightDef, type LightType, type CameraDef, type SkySun, type Background, type SceneSettings, DEFAULT_LIGHT, DEFAULT_CAMERA, DEFAULT_SCENE, DEFAULT_SUN,
  LEVEL_IRRADIANCE, irradianceOnAxis, powerForIrradiance, frameBox, parseAspect, sharpRange, TONES, DEFAULT_CLOUDS, DEFAULT_WISP, type Clouds, type LightPattern } from "../core/scene.ts"
import { portrayed } from "../core/eye.ts"
import { timedSun } from "../core/sunpath.ts"
import { VIEWS } from "../look/views.ts"
import { trianglesOf } from "../mesh/mesh.ts"

// ------------------------------------------------------------------ colocación común

const placeParams = {
  at: S.vec3("Dónde se pone, en el mundo.", { optional: true }),
  lookAt: S.any("A dónde mira: un punto [x, y, z] o el id de un objeto (su centro).", { optional: true, names: "object" }),
  target: S.refs("En vez de `at`: objeto u objetos alrededor de los que se coloca (por defecto, todo lo visible menos el suelo).", { optional: true }),
  view: S.str(`Desde dónde, por nombre: ${Object.keys(VIEWS).join(", ")}.`, { optional: true }),
  azimuth: S.num("Desde dónde, en grados: 0 = de frente (−Y), 90 = desde la derecha (+X), 180 = por detrás.", { optional: true }),
  elevation: S.num("Altura en grados: 0 = a la altura del objetivo, 90 = justo encima.", { optional: true, min: -90, max: 90 }),
  distance: S.num("Distancia al centro del objetivo en metros (por defecto, 2.5 veces su radio).", { optional: true, min: 1e-4 }),
}

const subjects = (tx: Tx): Obj[] => portrayed(tx.state)

/** Caja de unos objetos (o de lo que se retrata). */
function subjectBox(tx: Tx, ids?: string[]): Box {
  let box = emptyBox()
  const list = ids ? ids.map((id) => tx.obj(id)) : subjects(tx)
  for (const o of list) box = boxUnion(box, worldBox(tx.state, o))
  if (!boxValid(box)) {
    if (ids) throw new KultureError("bad_params", `"${ids.join(", ")}" no tiene geometría alrededor de la que colocarse.`, { path: "target", hint: "Usa `at` + `lookAt`, o apunta a un objeto de malla." })
    return { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] }
  }
  return box
}

export function viewAngles(p: Record<string, any>, def: [number, number]): [number, number] {
  if (p.view !== undefined) {
    const v = VIEWS[p.view]
    if (!v) throw new KultureError("bad_params", `Vista desconocida: "${p.view}".`, { path: "view", hint: `Vistas: ${Object.keys(VIEWS).join(", ")}, o azimuth y elevation en grados.${suggest(p.view, Object.keys(VIEWS))}` })
    return [p.azimuth ?? v.az, p.elevation ?? v.el]
  }
  return [p.azimuth ?? def[0], p.elevation ?? def[1]]
}

const dirOf = (az: number, el: number): Vec3 => {
  const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180
  return [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
}

/** Pone una luz o una cámara en un sitio del mundo. Si cuelga de algo, sigue colgando: solo cambian sus números. */
function settle(tx: Tx, o: Obj, at: Vec3, r: Vec3): void {
  if (!o.parent) { tx.update(o.id, { t: at, r }); return }
  const want = m4.compose(at, r, [1, 1, 1])
  hang(tx, o.id, o.parent, want)
  // Colgada de algo estirado más en un eje que en otro, ningún giro la deja como se pide: quedaría torcida y mirando a otro lado
  const now = worldMatrix(tx.state, tx.obj(o.id))
  if ([0, 4, 8].some((k) => v3.dist(v3.norm([now[k], now[k + 1], now[k + 2]]), [want[k], want[k + 1], want[k + 2]]) > 1e-6))
    throw new KultureError("unsupported", `"${o.id}" cuelga de algo estirado más en un eje que en otro ("${o.parent}"), y así no se puede apuntar.`, { hint: "Suéltala con object.parent (parent: null) antes de recolocarla, o cuélgala de un object.empty.", example: { op: "object.parent", target: o.id, parent: null } })
}
/**
 * A dónde está mirando de verdad una luz o una cámara. El punto que se apuntó vale mientras siga delante de ella; si la han llevado o girado con el grupo del
 * que cuelga, es el de su línea que queda más cerca del centro de lo que hay.
 */
function aimNow(state: State, o: Obj, aim: Vec3 | undefined): Vec3 {
  const w = worldMatrix(state, o), at = m4.point(w, [0, 0, 0]), dir = v3.norm(m4.dir(w, [0, 0, -1])), far = aim && v3.dist(at, aim)
  if (aim && far! > 1e-9 && v3.dist(v3.norm(v3.sub(aim, at)), dir) < 1e-4) return aim
  if (aim && !o.parent) return aim
  const box = sceneBox(state), long = boxValid(box) ? v3.dot(v3.sub(boxCenter(box), at), dir) : 0
  return v3.add(at, v3.scale(dir, long > 1e-3 ? long : far || 1))
}

function pointOf(tx: Tx, v: unknown, path: string): Vec3 {
  if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return [...v] as Vec3
  if (typeof v === "string") {
    const o = tx.obj(v)
    const b = worldBox(tx.state, o)
    return boxValid(b) ? boxCenter(b) : m4.point(worldMatrix(tx.state, o), [0, 0, 0])
  }
  throw new KultureError("bad_params", `\`${path}\` debe ser un punto [x, y, z] o el id de un objeto.`, { path, received: v, example: { at: [1, -2, 1.5], lookAt: "pieza" } })
}

/** Resuelve dónde va algo que mira y a qué punto apunta. `radius` es el del objetivo (para tamaños por defecto). */
function place(tx: Tx, p: Record<string, any>, defAngles: [number, number]): { at: Vec3; aim: Vec3; distance: number; radius: number } {
  const relative = p.target !== undefined || p.view !== undefined || p.azimuth !== undefined || p.elevation !== undefined || p.distance !== undefined
  if (p.at && relative && (p.view !== undefined || p.azimuth !== undefined || p.elevation !== undefined || p.distance !== undefined))
    throw new KultureError("bad_params", "Elige una forma de colocar: `at` + `lookAt`, o `target` con `view`/`azimuth`/`elevation`/`distance`.", { example: { target: "pieza", azimuth: -40, elevation: 45 } })
  const box = subjectBox(tx, p.target)
  const center = boxCenter(box), radius = Math.max(v3.len(boxSize(box)) / 2, 1e-3)
  if (p.at) {
    const aim = p.lookAt !== undefined ? pointOf(tx, p.lookAt, "lookAt") : center
    return { at: p.at, aim, distance: Math.max(v3.dist(p.at, aim), 1e-6), radius }
  }
  const [az, el] = viewAngles(p, defAngles)
  const aim = p.lookAt !== undefined ? pointOf(tx, p.lookAt, "lookAt") : center
  const distance = p.distance ?? radius * 2.5
  return { at: v3.add(aim, v3.scale(dirOf(az, el), distance)), aim, distance, radius }
}

const lightObj = (tx: Tx, id: string): Obj & { light: LightDef } => {
  const o = tx.obj(id)
  if (o.kind !== "light" || !o.light) {
    const ids = [...tx.objects.values()].filter((x) => x.kind === "light").map((x) => x.id)
    throw new KultureError("wrong_kind", `"${o.id}" no es una luz.`, { hint: `Luces: ${ids.join(", ") || "(ninguna; créala con light.create o light.rig)"}.` })
  }
  return o as Obj & { light: LightDef }
}
export const cameraObj = (tx: Tx, id: string) => {
  const o = tx.obj(id)
  if (o.kind !== "camera" || !o.camera) {
    const ids = [...tx.objects.values()].filter((x) => x.kind === "camera").map((x) => x.id)
    throw new KultureError("wrong_kind", `"${o.id}" no es una cámara.`, { hint: `Cámaras: ${ids.join(", ") || "(ninguna; créala con camera.frame)"}.` })
  }
  return o as Obj & { camera: NonNullable<Obj["camera"]> }
}

const summary = (id: string, l: LightDef, at: Vec3, distance: number) => {
  const E = irradianceOnAxis(l, distance)
  return { id, type: l.type, power: r3(l.power), position: rv(at), ...(l.aim ? { aimsAt: rv(l.aim) } : {}), distance: r3(distance), irradiance: r3(E), level: r3(E / LEVEL_IRRADIANCE) }
}

/** Hacia dónde mira la superficie a la que apunta una luz, si hay alguna y no es enorme de mirar. */
function facingAt(tx: Tx, from: Vec3, to: Vec3): Vec3 | null {
  const way = v3.norm(v3.sub(to, from)), far = v3.dist(from, to), near = 0.05 + 0.05 * far
  let best = near, out: Vec3 | null = null, left = 200_000
  for (const o of tx.state.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || !isShown(tx.state, o)) continue
    const b = worldBox(tx.state, o)
    if (to.some((v, c) => v < b.min[c] - near || v > b.max[c] + near) || (left -= o.mesh.nf) < 0) continue
    const { positions: P } = trianglesOf(evaluatedMesh(o), 180), W = worldMatrix(tx.state, o)
    for (let i = 0; i < P.length; i += 9) {
      const [p, q, r] = [0, 3, 6].map((k) => m4.point(W, [P[i + k], P[i + k + 1], P[i + k + 2]])), e = v3.sub(q, p), f = v3.sub(r, p), h = v3.cross(way, f), det = v3.dot(e, h)
      if (Math.abs(det) < 1e-14) continue
      const s = v3.sub(from, p), u = v3.dot(s, h) / det, g = v3.cross(s, e), v = v3.dot(way, g) / det, off = Math.abs(v3.dot(f, g) / det - far)
      if (u >= 0 && v >= 0 && u + v <= 1 && off < best) (best = off), (out = v3.norm(v3.cross(e, f)))
    }
  }
  return out && v3.dot(out, way) > 0 ? v3.scale(out, -1) : out
}
/** La luz que ya llega a un punto de las demás, sin contar lo que se tapa. `facing`: hacia dónde mira la superficie. */
function lightAt(tx: Tx, to: Vec3, but: string, facing: Vec3 | null): number {
  let sum = 0
  for (const o of tx.state.objects.values()) {
    if (o.kind !== "light" || !o.light || o.id === but || !isShown(tx.state, o)) continue
    const w = worldMatrix(tx.state, o), l = o.light as LightDef, at: Vec3 = [w[12], w[13], w[14]], away = v3.dist(at, to), front = v3.norm([-w[8], -w[9], -w[10]])
    const cos = l.type === "sun" ? 1 : v3.dot(front, v3.norm(v3.sub(to, at)))
    if (l.type === "spot" ? cos < Math.cos((l.angle * Math.PI) / 360) : l.type === "area" && cos <= 0) continue
    if (l.type !== "sun" && l.reach && away > l.reach) continue
    sum += irradianceOnAxis(l, Math.max(away, 1e-6)) * (l.type === "area" ? cos : 1) * (facing ? Math.max(0, -v3.dot(facing, l.type === "sun" ? front : v3.norm(v3.sub(to, at)))) : 1)
  }
  return sum
}
/** De un dibujo de luz (una ventana, unas hojas): cuánto mide donde cae, y si se va a distinguir entre lo que ya alumbra ahí. */
function castOf(tx: Tx, id: string, l: LightDef, from: Vec3, distance: number): Record<string, unknown> {
  const { pattern: g } = l
  if (!g || g.ies || !l.aim) return {}
  const wide = l.type === "sun" ? g.scale : 2 * distance * Math.tan((l.angle * Math.PI) / 360) * g.scale, facing = facingAt(tx, from, l.aim), slant = facing ? Math.max(0.05, -v3.dot(facing, v3.norm(v3.sub(l.aim, from)))) : 1, own = irradianceOnAxis(l, distance) * slant, others = lightAt(tx, l.aim, id, facing), share = own / (own + others || 1)
  if (share < 0.4) tx.warnings.push(`El dibujo de "${id}" casi no se distinguirá: donde cae ya llega ${r3(others / LEVEL_IRRADIANCE)} de las demás luces, y esta pone ${r3(own / LEVEL_IRRADIANCE)}. Con level: ${Math.ceil((1.5 * others) / slant / LEVEL_IRRADIANCE)} o más, o apartando de ahí las otras, se ve.`)
  return { pattern: { size: r3(wide), othersLevel: r3(others / LEVEL_IRRADIANCE) } }
}

// ------------------------------------------------------------------ luces

const lightProps = {
  color: S.color("Color de la luz.", { optional: true }),
  power: S.num("Potencia en vatios (point, spot, area) o W/m² (sun). A ciegas es difícil de acertar: mejor `level`.", { optional: true, min: 0 }),
  level: S.num("Cuánta luz llega al punto al que apunta: 1 = bien iluminado, 0.3 = relleno suave, 2 = muy fuerte. Se convierte a `power` con la distancia real.", { optional: true, min: 0 }),
  radius: S.num("point y spot: radio de la bombilla en metros (más = sombras más suaves).", { optional: true, min: 0 }),
  angle: S.num("spot: abertura del cono en grados. sun: tamaño del disco en grados (más = sombra más suave).", { optional: true, min: 0, max: 179 }),
  blend: S.num("spot: cuánto se difumina el borde del cono, de 0 a 1.", { optional: true, min: 0, max: 1 }),
  size: S.vec2("area: tamaño [ancho, alto] en metros. Cuanto más grande, más suave la sombra.", { optional: true }),
  shadow: S.bool("Si proyecta sombras.", { optional: true }),
  reach: S.num("Hasta cuántos metros llega: se apaga antes de ahí y no toca lo de detrás. Para llenar de luz un brazo o una cara sin que se note en el suelo. 0 lo quita. No va con el sol.", { optional: true, min: 0 }),
  only: S.any("Solo alumbra a estos objetos (y a lo que cuelga de ellos): un id o una lista. Un relleno para un personaje que no aclara el suelo ni la pared. null: a todos. Si hay varias luces así, todas llevan la misma lista.", { optional: true, nullable: true, names: "object" }),
  pattern: S.any(`Un dibujo delante de la luz (en spot y sun): ${Object.entries(GOBOS).map(([k, v]) => `${k} (${v})`).join(", ")}; o { gobo | image: "hojas.png", scale, soft, turn, dark, invert, seed }. scale: en el sol, los metros que mide; en un foco, qué parte del cono llena, de 0.01 a 1. soft, de 0 a 1, lo borroso. Y { ies: "luces/foco.ies" } (point o spot): reparte la luz como una bombilla de catálogo. null lo quita.`, { optional: true, nullable: true }),
}
/** Lee `only`. */
function onlyOf(v: unknown): readonly string[] | undefined {
  const list = v === null ? [] : Array.isArray(v) ? v : [v]
  if (list.some((x) => typeof x !== "string")) throw new KultureError("bad_params", "`only` es el id de un objeto o una lista de ids.", { path: "only", received: v, example: { only: ["ana", "sombrero"] } })
  return list.length ? list : undefined
}
/** Que existan los de `only`, y que ninguna otra luz pida otros: en cada punto solo se sabe si es de los elegidos o no. */
function onlyFor(tx: Tx, light: LightDef, id = ""): void {
  if (!light.only) return
  for (const x of light.only) tx.obj(x)
  const other = [...tx.state.objects.values()].find((o) => o.id !== id && o.light?.only && [...o.light.only].sort().join() !== [...light.only!].sort().join())
  if (other) throw new KultureError("unsupported", `"${other.id}" ya alumbra solo a otros: ${other.light!.only!.join(", ")}.`, { path: "only", hint: "Todas las luces con `only` llevan la misma lista: pon en las dos a todos los que quieras alumbrar aparte." })
}
/** Lee `pattern`. */
function patternOf(v: unknown, old: LightPattern | undefined, type: LightType): LightPattern | undefined {
  if (v === null || v === false) return undefined
  const example = { pattern: { gobo: "leaves", scale: 3, soft: 0.4 } }, bad = (path: string, why: string, received?: unknown): never => { throw new KultureError("bad_params", why, { path, received, example }) }
  let p = old
  if (v !== undefined) {
    const q = typeof v === "string" ? { gobo: v } : v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad("pattern", "`pattern` es el nombre de un dibujo o { gobo, image o ies, … }.", v), known = ["gobo", "image", "ies", "soft", "dark", "invert", "seed", "scale", "turn"]
    for (const k of Object.keys(q)) if (!known.includes(k)) bad(`pattern.${k}`, `Parámetro desconocido "pattern.${k}". Lleva ${known.join(", ")}.${suggest(k, known)}`)
    const from = (["gobo", "image", "ies"] as const).filter((k) => q[k] !== undefined), num = (k: string, usual: number, lo: number, hi: number): number => { const x = q[k] ?? usual; return typeof x === "number" && x >= lo && x <= hi ? x : bad(`pattern.${k}`, `\`pattern.${k}\` va de ${lo} a ${hi}.`, x) }
    if (from.length > 1 || (!from.length && !old)) bad("pattern", "Di uno: `gobo`, `image` o `ies`.", v)
    if (from.length && typeof q[from[0]] !== "string") bad(`pattern.${from[0]}`, "Es un nombre.", q[from[0]])
    if (q.gobo !== undefined && !GOBOS[q.gobo as string]) bad("pattern.gobo", `No hay ningún dibujo "${q.gobo}". Hay: ${Object.keys(GOBOS).join(", ")}.${suggest(String(q.gobo), Object.keys(GOBOS))}`)
    if (q.invert !== undefined && typeof q.invert !== "boolean") bad("pattern.invert", "Es true o false.", q.invert)
    const { gobo, image, ies, ...rest } = old ?? { soft: 0.15, dark: 0, invert: false, seed: 1, scale: type === "sun" ? 2 : 1, turn: 0 }, source = from.length ? { [from[0]]: q[from[0]] as string } : { ...(gobo ? { gobo } : {}), ...(image ? { image } : {}), ...(ies ? { ies } : {}) }
    p = { ...rest, ...source, soft: num("soft", rest.soft, 0, 1), dark: num("dark", rest.dark, 0, 1), invert: (q.invert as boolean) ?? rest.invert, seed: num("seed", rest.seed, 0, 1e6), scale: num("scale", rest.scale, 0.01, 1000), turn: num("turn", rest.turn, -3600, 3600) }
  }
  if (!p) return undefined
  if (p.ies ? type !== "point" && type !== "spot" : type !== "spot" && type !== "sun") throw new KultureError("bad_params", p.ies ? "Una bombilla de catálogo es de tipo point o spot." : "Un dibujo se pone delante de un foco (spot) o del sol (sun).", { path: "type", received: type, example: { type: p.ies ? "point" : "spot", ...example } })
  if (!p.ies && type === "spot" && p.scale > 1) throw new KultureError("bad_params", "En un foco, `pattern.scale` es qué parte del cono llena el dibujo: de 0.01 a 1.", { path: "pattern.scale", received: p.scale })
  return p
}
const TYPES: LightType[] = ["area", "point", "spot", "sun"]

function buildLight(p: Record<string, any>, old: LightDef | null, type: LightType, pl: { aim: Vec3; distance: number; radius: number }): LightDef {
  if (p.power !== undefined && p.level !== undefined) throw new KultureError("bad_params", "Usa `power` o `level`, no los dos.", { hint: "`level` es más fácil: 1 = bien iluminado en el punto al que apunta." })
  const base = old ?? { ...DEFAULT_LIGHT, type, radius: type === "sun" ? 0 : Math.max(0.01, pl.radius * 0.06), angle: type === "sun" ? 1.5 : 45, size: [Math.max(0.05, pl.radius * 1.4), Math.max(0.05, pl.radius * 1.4)] as [number, number] }
  const l: LightDef = {
    ...base, type,
    color: p.color ?? base.color,
    radius: p.radius ?? base.radius,
    angle: p.angle ?? base.angle,
    blend: p.blend ?? base.blend,
    size: (p.size ?? base.size) as [number, number],
    shadow: p.shadow ?? base.shadow,
    aim: pl.aim,
  }
  let power = base.power
  if (p.power !== undefined) power = p.power
  else if (p.level !== undefined || !old) power = powerForIrradiance(type, l.size, pl.distance, LEVEL_IRRADIANCE * (p.level ?? 1))
  const { pattern: _p, reach: old_, only: had, ...rest } = l, reach = p.reach ?? old_, only = p.only === undefined ? had : onlyOf(p.only), pattern = patternOf(p.pattern, type === base.type || p.pattern !== undefined ? base.pattern : undefined, type), out: LightDef = { ...rest, power, ...(reach && type !== "sun" ? { reach } : {}), ...(only ? { only } : {}), ...(pattern ? { pattern } : {}) }
  // Que el archivo exista y se entienda se mira ahora, no al hacer la imagen
  if (p.pattern) lightTable(out)
  return out
}

defineOp({
  name: "light.create",
  label: "Crear luz",
  summary:
    "Crea una luz. type: area (panel, sombras suaves: la mejor para producto), point (bombilla), spot (foco) o sun (sol, rayos paralelos). Se coloca con `at` + `lookAt`, o alrededor de un objetivo con `target` + `azimuth`/`elevation` (mismo convenio que look). Con `level` pides cuánta luz llega al objetivo (1 = bien iluminado) y Kulture calcula los vatios.",
  params: { name: S.str("Nombre; su id sale de aquí.", { optional: true }), type: S.enum(TYPES, "Tipo de luz.", { default: "area" }), ...placeParams, ...lightProps },
  examples: [{ name: "principal", target: "pieza", azimuth: -40, elevation: 45, level: 1 }, { name: "foco", type: "spot", at: [1, -2, 2], lookAt: "pieza", level: 1.5, angle: 35 }],
  run(tx, p) {
    const pl = place(tx, p, [-40, 45])
    const light = buildLight(p, null, p.type, pl)
    onlyFor(tx, light)
    const o = tx.add({ name: p.name ?? "luz", light, t: pl.at, r: aimEuler(pl.at, pl.aim) })
    tx.focus(pl.at)
    return { ...summary(o.id, light, pl.at, pl.distance), ...castOf(tx, o.id, light, pl.at, pl.distance) }
  },
})

defineOp({
  name: "light.update",
  label: "Cambiar luz",
  summary: "Cambia una luz: tipo, color, potencia o nivel, tamaño, y dónde está o a dónde mira. Si solo cambia de sitio, sigue apuntando al mismo punto.",
  params: { id: S.ref("Luz."), type: S.enum(TYPES, "Tipo de luz.", { optional: true }), ...placeParams, ...lightProps },
  examples: [{ id: "principal", level: 1.4 }, { id: "principal", azimuth: -70, elevation: 30 }],
  run(tx, p) {
    const o = lightObj(tx, p.id)
    const moved = p.at !== undefined || p.lookAt !== undefined || p.target !== undefined || p.view !== undefined || p.azimuth !== undefined || p.elevation !== undefined || p.distance !== undefined
    const here = m4.point(worldMatrix(tx.state, o), [0, 0, 0])
    let pl = { at: here, aim: aimNow(tx.state, o, o.light.aim), distance: 0, radius: 0.5 }
    if (moved) {
      // Si solo llega `at`, se conserva el punto al que apuntaba
      const q = p.at !== undefined && p.lookAt === undefined && p.target === undefined && o.light.aim ? { ...p, lookAt: pl.aim } : p
      pl = place(tx, q, [-40, 45])
    }
    pl.distance = Math.max(v3.dist(pl.at, pl.aim), 1e-6)
    // Al moverla con un nivel pedido antes, lo natural es conservar los vatios; `level` los recalcula con la distancia nueva
    const light = buildLight(p, o.light, p.type ?? o.light.type, pl)
    onlyFor(tx, light, o.id)
    tx.update(o.id, { light })
    if (moved) settle(tx, o, pl.at, aimEuler(pl.at, pl.aim))
    tx.focus(pl.at)
    return { ...summary(o.id, light, pl.at, pl.distance), ...castOf(tx, o.id, light, pl.at, pl.distance) }
  },
})

// Montajes: [id, tipo, azimut respecto a la cámara, elevación, nivel, tamaño (× radio del objetivo), distancia (× radio)]
// La cámara está en azimut 0: la principal va arriba y a su izquierda, el relleno al otro lado y el contra detrás.
type RigLight = [string, LightType, number, number, number, number, number]
const RIGS: Record<string, { does: string; lights: RigLight[] }> = {
  product: { does: "panel principal grande, relleno suave y contra: foto de producto", lights: [["luz.key", "area", -42, 48, 1, 1.8, 2.8], ["luz.fill", "area", 58, 14, 0.3, 2.4, 3.2], ["luz.rim", "area", 155, 42, 0.8, 1.3, 3]] },
  "three-point": { does: "principal, relleno y contra clásicos, más contrastados", lights: [["luz.key", "area", -45, 35, 1, 0.9, 2.8], ["luz.fill", "area", 50, 10, 0.22, 1.6, 3], ["luz.rim", "area", 150, 45, 1.2, 0.6, 3]] },
  soft: { does: "dos paneles enormes a los lados: luz envolvente casi sin sombras", lights: [["luz.key", "area", -60, 32, 0.75, 3.2, 3], ["luz.fill", "area", 60, 28, 0.6, 3.2, 3]] },
  dramatic: { does: "una luz lateral dura y un contra, sin relleno: mucho contraste", lights: [["luz.key", "area", -82, 24, 1.3, 0.5, 2.6], ["luz.rim", "area", 150, 30, 1.5, 0.45, 3]] },
  outdoor: { does: "aire libre: cielo físico con su sol; cámbialo con scene.environment { sunElevation }", lights: [] },
}

/** Azimut desde el que se mira la escena: el de la vista pedida, el de la cámara activa o el de la perspectiva. */
function viewerAzimuth(tx: Tx, p: Record<string, any>, center: Vec3): number {
  if (p.view !== undefined || p.azimuth !== undefined) return viewAngles(p, [35, 22])[0]
  const camId = p.camera ?? tx.scene.camera
  if (camId) {
    const eye = m4.point(worldMatrix(tx.state, cameraObj(tx, camId)), [0, 0, 0])
    const d = v3.sub(eye, center)
    if (Math.hypot(d[0], d[1]) > 1e-9) return (Math.atan2(d[0], -d[1]) * 180) / Math.PI
  }
  return 35
}

function rig(tx: Tx, p: Record<string, any>, preset: string): { lights: ReturnType<typeof summary>[]; replaced: string[] } {
  const def = RIGS[preset]
  if (!def) throw new KultureError("bad_params", `Montaje de luces desconocido: "${preset}".`, { path: "preset", hint: `Montajes: ${Object.entries(RIGS).map(([k, v]) => `${k} (${v.does})`).join("; ")}.${suggest(preset, Object.keys(RIGS))}` })
  const box = subjectBox(tx, p.target)
  const center = boxCenter(box), radius = Math.max(v3.len(boxSize(box)) / 2, 1e-3)
  const az0 = viewerAzimuth(tx, p, center)
  // Idempotente: probar otro montaje no acumula luces
  const replaced = [...tx.objects.values()].filter((o) => o.kind === "light" && o.tags.includes("rig")).map((o) => o.id)
  for (const id of replaced) if (tx.objects.has(id)) tx.remove(id)
  const k = p.level ?? 1
  const lights = def.lights.map(([id, type, az, el, level, size, dist]) => {
    const distance = type === "sun" ? radius * dist : radius * dist
    const at = v3.add(center, v3.scale(dirOf(az0 + az, el), distance))
    const sz: [number, number] = [Math.max(0.02, radius * size), Math.max(0.02, radius * size)]
    const light: LightDef = { ...DEFAULT_LIGHT, type, color: type === "sun" ? "#fff3df" : "#ffffff", size: sz, angle: type === "sun" ? 1.5 : 45, radius: 0, aim: center, power: powerForIrradiance(type, sz, distance, LEVEL_IRRADIANCE * level * k) }
    const o = tx.add({ name: id, light, t: at, r: aimEuler(at, center), tags: ["rig"] })
    return summary(o.id, light, at, distance)
  })
  if (preset === "outdoor") tx.setScene({ environment: { ...tx.scene.environment, preset: "sky", strength: k, sun: { ...DEFAULT_SUN, azimuth: r3(((az0 - 50 + 540) % 360) - 180) } } })
  tx.focus(center)
  return { lights, replaced }
}

defineOp({
  name: "light.rig",
  label: "Montar luces",
  summary: `Monta un juego de luces alrededor de un objetivo, colocadas según su tamaño y según desde dónde se mira (la cámara activa, o \`view\`/\`azimuth\`). Sustituye el montaje anterior: se puede repetir para probar otro. Montajes: ${Object.entries(RIGS).map(([k, v]) => `${k} (${v.does})`).join("; ")}.`,
  params: {
    target: S.refs("Qué se ilumina (por defecto, todo lo visible menos el suelo).", { optional: true }),
    preset: S.str("Montaje.", { default: "product" }),
    view: placeParams.view,
    azimuth: placeParams.azimuth,
    camera: S.ref("Cámara desde la que se mirará (por defecto, la activa).", { optional: true }),
    level: S.num("Multiplica la luz de todo el montaje (1 = normal).", { optional: true, min: 0 }),
  },
  examples: [{ target: "pieza", preset: "product" }, { preset: "dramatic", azimuth: 20, level: 1.2 }],
  run: (tx, p) => ({ preset: p.preset, ...rig(tx, p, p.preset) }),
})

// ------------------------------------------------------------------ cámaras

const opticsParams = {
  fstop: S.any("Apertura: con 1.4–2.8 se desenfoca lo que queda delante o detrás de lo enfocado; con 8–16 casi todo sale nítido; null = todo nítido.", { optional: true, nullable: true }),
  focus: S.any("Qué queda nítido: el id de un objeto (lo sigue si se mueve) o un punto [x, y, z]. Por defecto, a donde mira (null lo devuelve ahí).", { optional: true, names: "object", nullable: true }),
  exposure: S.num("Compensación de exposición, en pasos: se suma a la de la escena (+1 duplica la luz). Se anima (anim.tween, anim.keys): una cámara que pasa del sol a la sombra y se va acostumbrando.", { optional: true, min: -10, max: 10 }),
  blades: S.int("Palas del diafragma: las luces desenfocadas salen con esa forma (0 = redondas, 6 = hexágonos).", { optional: true, min: 0, max: 12 }),
}
/** Sin perspectiva: un alzado, un plano, una vista técnica. */
const orthoParam = S.any("Sin perspectiva (alzados, planos): cuántos metros abarca el lado mayor de la imagen. null = con perspectiva.", { optional: true, nullable: true })
const rollParam = S.num("Inclina la cámara sobre su eje, en grados (horizonte torcido).", { optional: true, min: -180, max: 180 })
const bendParam = S.any("Lente que dobla las rectas hacia los bordes: \"action\" (cámara de acción, tipo GoPro; con lens de 14 a 20), o [k1, k2], como los da una calibración (radio en focales; k1 negativo, barril). null = lente perfecta. Se ve en render; look enseña la lente perfecta.", { optional: true, nullable: true })
const fisheyeParam = S.any("Ojo de pez: los grados que abarca de esquina a esquina (180, lo corriente), o { degrees: 180, circle: true } para el círculo entero con negro alrededor (cúpulas). null = lente normal. Se ve en render; look enseña solo el centro.", { optional: true, nullable: true })
const shiftParam = S.any("Lente corrida sin girar la cámara: [a la derecha, hacia arriba], en partes del lado mayor de la imagen (0.2 = un quinto). null = centrada.", { optional: true, nullable: true })
const uprightParam = S.bool("Verticales rectas, como en las fotos de arquitectura: mira a lo mismo sin que los edificios se caigan hacia atrás.", { optional: true })
/** Las de acción, medidas en un vídeo: unos 100° de ancho con 17.5 mm. */
const ACTION: [number, number] = [-0.136, 0.027]
function bendOf(p: Record<string, any>, c: CameraDef, ortho: number | null): CameraDef["bend"] {
  const v = p.bend === undefined ? (c.bend ?? null) : p.bend === "action" ? ACTION : p.bend
  if (v === null) return null
  if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 2))) throw new KultureError("bad_params", "`bend` es \"action\", dos números [k1, k2] entre −2 y 2, o null.", { path: "bend", received: p.bend, example: { bend: [-0.136, 0.027] } })
  if (ortho !== null && p.bend) throw new KultureError("bad_params", "Una cámara ortográfica no tiene objetivo: `bend` no sirve con `ortho`.", { path: "bend" })
  return ortho === null ? [v[0], v[1]] : null
}
/** Lee `ortho` y comprueba que no se pida a la vez lo que solo tiene un objetivo de verdad. */
function orthoOf(p: Record<string, any>, c: CameraDef): number | null {
  const ortho = p.ortho === undefined ? (c.ortho ?? null) : p.ortho
  if (ortho !== null && !(typeof ortho === "number" && ortho > 0 && Number.isFinite(ortho))) throw new KultureError("bad_params", "`ortho` son los metros que abarca el lado mayor de la imagen, o null para volver a la perspectiva.", { path: "ortho", received: p.ortho, example: { ortho: 2.5 } })
  if (ortho !== null) for (const k of ["fstop", "lens"]) if (p[k] !== undefined && p[k] !== null) throw new KultureError("bad_params", `Una cámara ortográfica no tiene objetivo: \`${k}\` no sirve con \`ortho\`.`, { path: k, hint: "Para acercarte o alejarte, cambia `ortho`. Para que tenga perspectiva y desenfoque, `ortho: null`." })
  return ortho
}
/** El ojo de pez, la lente corrida y las verticales rectas; lo que no se diga se queda como estaba. */
function lensOf(p: Record<string, any>, c: CameraDef, ortho: number | null): Pick<CameraDef, "fisheye" | "shift" | "upright"> {
  const wide = p.fisheye === undefined ? (c.fisheye ?? null) : typeof p.fisheye === "number" ? { degrees: p.fisheye, circle: false } : p.fisheye, off = p.shift === undefined ? (c.shift ?? null) : p.shift, upright = p.upright ?? c.upright ?? false
  if (wide !== null && !(typeof wide === "object" && typeof wide.degrees === "number" && wide.degrees >= 10 && wide.degrees <= 360 && (wide.circle === undefined || typeof wide.circle === "boolean") && Object.keys(wide).every((k) => k === "degrees" || k === "circle"))) throw new KultureError("bad_params", "`fisheye` son los grados que abarca, de 10 a 360, o { degrees, circle }, o null.", { path: "fisheye", received: p.fisheye, example: { fisheye: 180 } })
  if (off !== null && !(Array.isArray(off) && off.length === 2 && off.every((x) => typeof x === "number" && Math.abs(x) <= 2))) throw new KultureError("bad_params", "`shift` son dos números entre −2 y 2 ([a la derecha, hacia arriba]), o null.", { path: "shift", received: p.shift, example: { shift: [0, 0.2] } })
  if (wide !== null && ortho !== null) throw new KultureError("bad_params", "Una cámara ortográfica no tiene objetivo: `fisheye` no sirve con `ortho`.", { path: p.fisheye === undefined ? "ortho" : "fisheye" })
  for (const k of ["shift", "upright", "bend", "fstop"]) if (p.fisheye && p[k]) throw new KultureError("bad_params", `Un ojo de pez no lleva \`${k}\`.`, { path: k, hint: "Para volver a la lente normal, `fisheye: null`." })
  return { fisheye: wide && { degrees: wide.degrees, circle: !!wide.circle }, shift: off && (off[0] || off[1]) ? [off[0], off[1]] : null, upright }
}
/** Solo lo que tiene: una cámara corriente se guarda como siempre. */
const lensOnly = (l: Pick<CameraDef, "fisheye" | "shift" | "upright">): Partial<CameraDef> => ({ ...(l.fisheye ? { fisheye: l.fisheye } : {}), ...(l.shift ? { shift: l.shift } : {}), ...(l.upright ? { upright: true } : {}) })
/** Con qué mira, para la respuesta. */
export const glass = (c: CameraDef): Record<string, unknown> => ({ ...(c.ortho ? { ortho: r3(c.ortho) } : { lens: c.lens }), ...(c.roll ? { roll: r3(c.roll) } : {}), ...(c.bend ? { bend: c.bend } : {}), ...(c.fisheye ? { fisheye: c.fisheye.circle ? c.fisheye : c.fisheye.degrees } : {}), ...(c.shift ? { shift: c.shift } : {}), ...(c.upright ? { upright: true } : {}) })
/** Lee apertura y enfoque; lo que no se diga se queda como estaba. */
function optics(tx: Tx, p: Record<string, any>, old: CameraDef): Pick<CameraDef, "fstop" | "focus" | "blades" | "exposure"> {
  let fstop = old.fstop ?? null
  if (p.fstop !== undefined) {
    if (p.fstop !== null && !(typeof p.fstop === "number" && p.fstop >= 0.5 && p.fstop <= 64)) throw new KultureError("bad_params", "`fstop` es el número f: de 0.5 a 64, o null para que todo salga nítido.", { path: "fstop", received: p.fstop, example: { fstop: 2.8, focus: "pieza" } })
    fstop = p.fstop
  }
  let focus = old.focus ?? null
  if (p.focus !== undefined) focus = p.focus === null ? null : typeof p.focus === "string" ? tx.obj(p.focus).id : pointOf(tx, p.focus, "focus")
  const exposure = p.exposure ?? old.exposure ?? 0
  return { fstop, focus, blades: p.blades ?? old.blades ?? 0, ...(exposure || old.exposure !== undefined ? { exposure } : {}) }
}
/** Lo que una IA necesita saber del enfoque sin mirar la imagen: a qué distancia y entre qué distancias se ve nítido. */
function opticsSummary(tx: Tx, c: CameraDef, eye: Vec3): Record<string, unknown> {
  if (!c.fstop) return {}
  const at = typeof c.focus === "string" ? boxCenter(subjectBox(tx, [c.focus])) : c.focus ?? c.aim ?? eye
  const d = Math.max(1e-3, v3.dist(eye, at as Vec3)), { near, far } = sharpRange(c.lens, c.fstop, d)
  return { fstop: c.fstop, ...(c.focus ? { focus: c.focus } : {}), focusDistance: r3(d), sharp: { from: r3(near), to: Number.isFinite(far) ? r3(far) : "infinito" } }
}

defineOp({
  name: "camera.create",
  label: "Crear cámara",
  summary: "Crea una cámara en un punto mirando a otro. Para encuadrar un objeto sin calcular distancias, usa camera.frame.",
  params: {
    name: S.str("Nombre; su id sale de aquí.", { optional: true }),
    at: S.vec3("Dónde está."),
    lookAt: S.any("A dónde mira: un punto [x, y, z] o el id de un objeto.", { names: "object" }),
    lens: S.num("Focal en mm: 24 angular, 50 normal, 85 retrato (aplana y favorece al producto). 50 si no se dice.", { optional: true, min: 8, max: 600 }),
    ortho: orthoParam,
    bend: bendParam,
    fisheye: fisheyeParam,
    shift: shiftParam,
    upright: uprightParam,
    roll: rollParam,
    ...opticsParams,
    active: S.bool("Usarla para el render (por defecto, sí si no hay otra activa).", { optional: true }),
  },
  examples: [{ name: "camara", at: [1.2, -2, 1], lookAt: "pieza", lens: 70 }, { name: "detalle", at: [0.4, -0.7, 0.4], lookAt: "pieza", lens: 85, fstop: 2.8 }],
  run(tx, p) {
    const aim = pointOf(tx, p.lookAt, "lookAt")
    const ortho = orthoOf(p, DEFAULT_CAMERA), bend = bendOf(p, DEFAULT_CAMERA, ortho), camera: CameraDef = { ...DEFAULT_CAMERA, lens: p.lens ?? DEFAULT_CAMERA.lens, aim, ...optics(tx, p, DEFAULT_CAMERA), ortho, ...(bend ? { bend } : {}), ...lensOnly(lensOf(p, DEFAULT_CAMERA, ortho)), roll: p.roll ?? 0 }
    const o = tx.add({ name: p.name ?? "camara", camera, t: p.at, r: aimEuler(p.at, aim, camera.roll) })
    if (p.active ?? !tx.scene.camera) tx.setScene({ camera: o.id })
    tx.focus(p.at)
    return { id: o.id, position: rv(p.at), aimsAt: rv(aim), ...glass(camera), ...opticsSummary(tx, camera, p.at), active: tx.scene.camera === o.id }
  },
})

defineOp({
  name: "camera.update",
  label: "Cambiar cámara",
  summary: "Cambia una cámara: dónde está, a dónde mira, su focal o si es la activa. Si solo cambia de sitio, sigue mirando al mismo punto.",
  params: {
    id: S.ref("Cámara."),
    at: S.vec3("Posición nueva.", { optional: true }),
    lookAt: S.any("Punto u objeto al que mira.", { optional: true, names: "object" }),
    lens: S.num("Focal en mm.", { optional: true, min: 8, max: 600 }),
    ortho: orthoParam,
    bend: bendParam,
    fisheye: fisheyeParam,
    shift: shiftParam,
    upright: uprightParam,
    roll: rollParam,
    ...opticsParams,
    active: S.bool("Usarla para el render.", { optional: true }),
  },
  examples: [{ id: "camara", lens: 100 }, { id: "camara", fstop: 2, focus: "pieza" }],
  run(tx, p) {
    const o = cameraObj(tx, p.id)
    const w = worldMatrix(tx.state, o)
    const at: Vec3 = p.at ?? m4.point(w, [0, 0, 0])
    const aim = p.lookAt !== undefined ? pointOf(tx, p.lookAt, "lookAt") : aimNow(tx.state, o, o.camera.aim)
    const { fisheye: _f, shift: _s, upright: _u, ...plain } = o.camera, ortho = orthoOf(p, o.camera), camera: CameraDef = { ...plain, ...lensOnly(lensOf(p, o.camera, ortho)), lens: p.lens ?? o.camera.lens, aim, ...optics(tx, p, o.camera), ortho, bend: bendOf(p, o.camera, ortho), roll: p.roll ?? o.camera.roll ?? 0 }
    tx.update(o.id, { camera })
    if (p.at || p.lookAt !== undefined || p.roll !== undefined) settle(tx, o, at, aimEuler(at, aim, camera.roll))
    if (p.active === true) tx.setScene({ camera: o.id })
    if (p.active === false && tx.scene.camera === o.id) tx.setScene({ camera: null })
    tx.focus(at)
    return { id: o.id, position: rv(at), aimsAt: rv(aim), ...glass(camera), ...opticsSummary(tx, camera, at), active: tx.scene.camera === o.id }
  },
})

/** Vértices en el mundo de unos objetos (o de lo que se retrata), para ceñir el encuadre a la silueta. */
function subjectPoints(tx: Tx, ids?: string[]): Float64Array {
  const list = (ids ? ids.map((id) => tx.obj(id)) : subjects(tx)).filter((o) => o.kind === "mesh" && o.mesh)
  const meshes = list.map((o) => ({ P: evaluatedMesh(o).P, w: worldMatrix(tx.state, o) }))
  const total = meshes.reduce((n, m) => n + m.P.length / 3, 0)
  // Con mallas enormes basta una muestra: el encuadre no cambia por un vértice
  const step = Math.max(1, Math.ceil(total / 200_000))
  const out: number[] = []
  for (const { P, w } of meshes)
    for (let i = 0; i < P.length; i += 3 * step) out.push(w[0] * P[i] + w[4] * P[i + 1] + w[8] * P[i + 2] + w[12], w[1] * P[i] + w[5] * P[i + 1] + w[9] * P[i + 2] + w[13], w[2] * P[i] + w[6] * P[i + 1] + w[10] * P[i + 2] + w[14])
  return Float64Array.from(out)
}

/** Sin perspectiva: qué trozo del mundo hay que abarcar y desde dónde, por fuera de todo lo que hay en la escena. */
function frameFlat(tx: Tx, box: Box, az: number, el: number, fill: number, points: Float64Array): { eye: Vec3; aim: Vec3; distance: number; ortho: number } {
  const c = boxCenter(box), a = az * DEG, e = el * DEG, dir: Vec3 = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
  const w = m4.rotationEuler(aimEuler(v3.add(c, dir), c)), axes: Vec3[] = [[w[0], w[1], w[2]], [w[4], w[5], w[6]]], aspect = tx.scene.aspect
  const [x, y] = axes.map((k) => {
    let lo = Infinity, hi = -Infinity
    const see = (p: Vec3) => {
      const v = v3.dot(p, k)
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
    for (let i = 0; i < points.length; i += 3) see([points[i], points[i + 1], points[i + 2]])
    if (!points.length) for (let i = 0; i < 8; i++) see([i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]])
    return { mid: (lo + hi) / 2, size: Math.max(1e-4, hi - lo) / fill }
  })
  const all = sceneBox(tx.state), out = boxValid(all) ? boxUnion(all, box) : box, distance = v3.dot(dir, dir.map((v, k) => (v > 0 ? out.max[k] : out.min[k])) as Vec3) - v3.dot(dir, c) + v3.len(boxSize(out)) * 0.1 + 0.1
  const aim = v3.add(c, v3.add(v3.scale(axes[0], x.mid - v3.dot(c, axes[0])), v3.scale(axes[1], y.mid - v3.dot(c, axes[1]))))
  return { eye: v3.add(aim, v3.scale(dir, distance)), aim, distance, ortho: aspect >= 1 ? Math.max(x.size, y.size * aspect) : Math.max(y.size, x.size / aspect) }
}

function frame(tx: Tx, p: Record<string, any>): { id: string; position: Vec3; aimsAt: Vec3; distance: number; fill: number; [k: string]: unknown } {
  const box = subjectBox(tx, p.target)
  const [az, el] = viewAngles(p, [35, 22])
  const lens = p.lens ?? 70, fill = p.fill ?? 0.8, points = subjectPoints(tx, p.target)
  if (p.ortho) orthoOf({ ...p, ortho: 1 }, DEFAULT_CAMERA)
  const f: { eye: Vec3; aim: Vec3; distance: number; ortho?: number } = p.ortho ? frameFlat(tx, box, az, el, fill, points) : frameBox(box.min, box.max, az, el, lens, tx.scene.aspect, fill, points)
  // La cámara de una foto está donde se hizo la foto: encuadrar otra cosa no la mueve
  const active = tx.scene.camera ? tx.objects.get(tx.scene.camera) : undefined, existing = p.id ?? (active && !active.camera?.photo && p.name === undefined ? active.id : null)
  if (p.id !== undefined && cameraObj(tx, p.id).camera.photo) throw new KultureError("bad_params", `"${p.id}" está puesta donde se hizo su foto: moverla dejaría de servir para comparar.`, { path: "id", hint: "Sin `id` se crea otra cámara (dale un nombre con `name`). Para reajustarla a la foto, camera.match { id }.", example: { op: "camera.frame", name: "producto", azimuth: 35, elevation: 20 } })
  const old = existing ? cameraObj(tx, existing).camera : DEFAULT_CAMERA
  const camera: CameraDef = { ...DEFAULT_CAMERA, lens, aim: f.aim, ...(f.ortho ? { ortho: f.ortho } : optics(tx, p, old)) }
  const r = aimEuler(f.eye, f.aim)
  let id: string
  if (existing) {
    const o = cameraObj(tx, existing)
    tx.update(o.id, { camera, t: f.eye, r, parent: null })
    id = o.id
  } else id = tx.add({ name: p.name ?? "camara", camera, t: f.eye, r }).id
  tx.setScene({ camera: id })
  tx.focus(f.aim)
  return { id, position: rv(f.eye), aimsAt: rv(f.aim), distance: r3(f.distance), ...glass(camera), fill, ...opticsSummary(tx, camera, f.eye) }
}

defineOp({
  name: "camera.frame",
  label: "Encuadrar",
  summary: "Coloca la cámara para que un objetivo ocupe el encuadre: calcula sola la distancia. Reutiliza la cámara activa (o crea `camara`) y la deja activa. Ángulos como en look: azimuth 0 de frente, 90 desde la derecha; elevation hacia arriba.",
  params: {
    id: S.ref("Cámara que se mueve (por defecto, la activa).", { optional: true }),
    name: S.str("Nombre: con él se crea una cámara nueva en vez de mover la activa.", { optional: true }),
    target: S.refs("Qué se encuadra (por defecto, todo lo visible menos el suelo).", { optional: true }),
    view: placeParams.view,
    azimuth: placeParams.azimuth,
    elevation: placeParams.elevation,
    lens: S.num("Focal en mm (70 por defecto; 85–100 para producto).", { optional: true, min: 8, max: 600 }),
    ortho: S.bool("Sin perspectiva: un alzado o una planta exactos, con las paralelas paralelas.", { default: false }),
    fill: S.num("Fracción del encuadre que ocupa el objetivo, de 0.1 a 1.", { optional: true, min: 0.1, max: 1 }),
    ...opticsParams,
  },
  examples: [{ target: "pieza", azimuth: 35, elevation: 20 }, { view: "front", lens: 100, fill: 0.7 }, { target: "pieza", view: "top", ortho: true }],
  run: (tx, p) => frame(tx, p),
})

// ------------------------------------------------------------------ escena

/** Si ya hay un sol puesto a mano, el cielo nuevo se coloca con él (y no añade otro). */
function sunOf(tx: Tx): SkySun | null {
  const o = [...tx.objects.values()].find((x) => x.kind === "light" && x.light?.type === "sun" && isShown(tx.state, x))
  if (!o) return null
  const d = m4.dir(worldMatrix(tx.state, o), [0, 0, 1])
  return { ...DEFAULT_SUN, elevation: r3((Math.asin(Math.min(1, Math.max(-1, d[2]))) * 180) / Math.PI), azimuth: r3((Math.atan2(d[0], -d[1]) * 180) / Math.PI) }
}
/** Lee la noche: con el sol bien puesto, las estrellas salen solas. */
function nightOf(stars: number | undefined, moon: unknown, old: Night | undefined, up: number): Night | undefined {
  const bad = (path: string, why: string): never => { throw new KultureError("bad_params", `\`${path}\`: ${why}.`, { path, received: moon, example: { op: "scene.environment", sunElevation: -14, moon: { elevation: 30, azimuth: 150, phase: 0.8 } } }) }
  let m = old?.moon
  if (moon === null || moon === false) m = undefined
  else if (moon === true) m ??= DEFAULT_MOON
  else if (moon !== undefined) {
    if (typeof moon !== "object" || Array.isArray(moon)) bad("moon", "es true, { elevation, azimuth, phase, size, light } o null")
    const span: Record<string, [number, number]> = { elevation: [-2, 90], azimuth: [-720, 720], phase: [-1, 1], size: [0.1, 30], light: [0, 1] }, given = moon as Record<string, unknown>
    for (const [k, v] of Object.entries(given)) { if (!span[k]) bad(`moon.${k}`, `no existe; hay ${Object.keys(span).join(", ")}`); if (typeof v !== "number" || !(v >= span[k][0] && v <= span[k][1])) bad(`moon.${k}`, `es un número entre ${span[k][0]} y ${span[k][1]}`) }
    m = { ...(m ?? DEFAULT_MOON), ...(given as Partial<typeof DEFAULT_MOON>) }
  }
  const s = stars ?? old?.stars ?? (up < -4 || m ? 1 : 0)
  return s || m || old ? { stars: s, ...(m ? { moon: m } : {}) } : undefined
}
/** Lee las nubes altas de un cielo: una cantidad, los ajustes que cambian o null. */
function cloudsOf(v: unknown, old: Clouds | undefined): Clouds | undefined {
  const bad = (path: string, why: string): never => {
    throw new KultureError("bad_params", `\`${path}\`: ${why}.`, { path, received: v, example: { op: "scene.environment", clouds: { amount: 0.4, heading: 70, wisps: [{ from: [170, 35], to: [150, 28], width: 3, hook: 0.8 }] } } })
  }
  const num = (path: string, x: unknown, min: number, max: number): number => (typeof x === "number" && x >= min && x <= max ? x : bad(path, `es un número entre ${min} y ${max}`))
  if (v === null || v === 0) return undefined
  if (typeof v === "number") return { ...(old ?? DEFAULT_CLOUDS), amount: num("clouds", v, 0, 1) }
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("clouds", "es una cantidad de 0 a 1, un objeto o null")
  const given = v as Record<string, unknown>, out: Record<string, unknown> = { ...(old ?? { ...DEFAULT_CLOUDS, ...(given.wisps && given.amount === undefined ? { amount: 0 } : {}) }) }
  const limits: Record<string, [number, number]> = { amount: [0, 1], heading: [-720, 720], size: [0.1, 5], opacity: [0, 1], seed: [0, 1e6] }
  for (const [k, x] of Object.entries(given)) {
    if (k === "wisps") continue
    if (!limits[k]) bad(`clouds.${k}`, `no existe; hay ${Object.keys(limits).join(", ")} y wisps`)
    out[k] = num(`clouds.${k}`, x, ...limits[k])
  }
  if (given.wisps !== undefined) {
    if (!Array.isArray(given.wisps) || given.wisps.length > 400) bad("clouds.wisps", "es una lista de hasta 400 mechones")
    const span: Record<string, [number, number]> = { width: [0.05, 60], opacity: [0, 1], bend: [-1, 1], hook: [0, 1], soft: [0, 1] }
    out.wisps = (given.wisps as Record<string, unknown>[]).map((w, i) => {
      const path = `clouds.wisps[${i}]`, end = (k: string): [number, number] => {
        const q = w?.[k]
        if (!Array.isArray(q) || q.length !== 2) return bad(`${path}.${k}`, "es [rumbo, altura] en grados")
        return [num(`${path}.${k}[0]`, q[0], -720, 720), num(`${path}.${k}[1]`, q[1], 0, 90)]
      }
      const made: Record<string, unknown> = { ...DEFAULT_WISP, from: end("from"), to: end("to") }
      for (const [k, x] of Object.entries(w)) if (k !== "from" && k !== "to") made[k] = span[k] ? num(`${path}.${k}`, x, ...span[k]) : bad(`${path}.${k}`, `no existe; hay from, to, ${Object.keys(span).join(", ")}`)
      return made
    })
  }
  return out as unknown as Clouds
}
const ENV_PRESETS = ["studio", "soft", "sky", "image", "color"]

defineOp({
  name: "scene.environment",
  label: "Cambiar entorno",
  summary: "El entorno rodea la escena: la ilumina y es lo que se ve en los reflejos. preset: studio (cajas de luz sobre gris: producto), soft (cúpula uniforme, sin sombras marcadas), sky (cielo físico con su sol: elige `sunElevation` y salen solos el azul, el ocaso y las sombras), image (foto esférica HDR) o color (degradado propio con top, horizon y bottom).",
  params: {
    preset: S.enum(ENV_PRESETS, "Tipo de entorno.", { optional: true }),
    strength: S.num("Cuánta luz da (1 = normal, 0 = apagado: solo iluminan las luces).", { optional: true, min: 0, max: 100 }),
    rotation: S.num("Giro alrededor del eje vertical, en grados.", { optional: true }),
    sunElevation: S.num("sky: altura del sol en grados. 60 mediodía, 25 tarde, 4 ocaso dorado, −4 anochecer.", { optional: true, min: -18, max: 90 }),
    sunAzimuth: S.num("sky: de dónde viene el sol, como en look: 0 de frente (−Y), 90 desde la derecha, 180 a contraluz.", { optional: true }),
    hour: S.num("sky: en vez de su altura, la hora solar, de 0 a 24 (a las 12, en lo más alto): el sol sale, sube y se pone por donde debe. Animada (anim.tween { target: \"scene\", hour: 20 }), pasa el día.", { optional: true, min: 0, max: 240 }),
    day: S.num("sky: con `hour`, el día del año: 80 primavera, 172 el más largo en el norte, 355 el más corto.", { optional: true, min: 1, max: 366 }),
    longitude: S.num("sky: con `hour`, los grados al este (−3.7 Madrid, −58.4 Buenos Aires). Entonces `hour` es la hora del reloj de allí, y el sol sale y se pone a la que dicen los almanaques.", { optional: true, min: -180, max: 180 }),
    utc: S.num("sky: con `longitude`, las horas de diferencia de su reloj con UTC, contando la de verano: 1 en Madrid en invierno, 2 en verano. Sin él, las de su huso.", { optional: true, min: -12, max: 14 }),
    latitude: S.num("sky: con `hour`, la latitud en grados: 40 Madrid, 0 el ecuador, −34 Buenos Aires.", { optional: true, min: -90, max: 90 }),
    north: S.num("sky: con `hour`, hacia dónde está el norte, como sunAzimuth: 180 (sin decirlo) al fondo, +Y, como en un mapa.", { optional: true }),
    haze: S.num("sky: bruma. 1 día claro, 0.3 aire de montaña, 4 calima (sol difuso y cielo blanquecino).", { optional: true, min: 0, max: 10 }),
    sunSize: S.num("sky: diámetro del sol en grados (0.53 el real; 3 = sombras suaves, como con nubes finas).", { optional: true, min: 0.05, max: 40 }),
    sunPattern: S.any("sky: lo que tiene delante el sol, como `pattern` en light.create: \"leaves\" (bajo un árbol), \"blinds\" (una persiana), { gobo, scale, soft }… null lo quita.", { optional: true, nullable: true }),
    altitude: S.num("sky: a cuántos metros sobre el mar se está. Arriba hay menos aire por medio: a 4000, azul profundo.", { optional: true, min: 0, max: 8000 }),
    belt: S.any("sky: color que tiñe la franja del horizonte (los 3° de más abajo): polvo, humo de ciudad, el cinturón rosado frente a un sol bajo. null lo quita.", { optional: true, nullable: true }),
    polarizer: S.num("sky: filtro polarizador delante de la cámara: oscurece el cielo a 90° del sol y las nubes resaltan. 0 nada, 0.3 se nota, 1 cielo casi negro. No cambia la luz de la escena.", { optional: true, min: 0, max: 1 }),
    clouds: S.any("sky: nubes altas, cirros finos peinados por el viento. Cuánto cielo ocupan (0.3 unos mechones, 1 cubierto) o { amount, heading (hacia dónde los lleva el viento, como sunAzimuth), size, opacity, seed, wisps }. wisps: mechones colocados, [{ from: [rumbo, altura], to: [rumbo, altura], width, opacity, bend, hook, soft }] en grados. null las quita. Se ven con scene.set { background: 'environment' }.", { optional: true, nullable: true }),
    stars: S.num("sky: estrellas, con el sol puesto (sunElevation por debajo de −4; negro del todo, −13). 1, como en el campo; 0, ninguna; 3, de foto larga. Salen solas de noche.", { optional: true, min: 0, max: 20 }),
    moon: S.any("sky: la luna, que se ve y alumbra: true, o { elevation, azimuth (como el sol), phase (1 llena, 0.5 media, 0.15 fina; en negativo, la otra media), size (grados: 0.53 la real, 1.5 de película), light (0.05 noche clara; 0.01, cerrada) }. null la quita.", { optional: true, nullable: true }),
    image: S.str("image: foto esférica .hdr o .exr dentro de proyectos/. Su centro queda detrás de lo que se fotografía de frente.", { optional: true }),
    top: S.color("Color del cielo (preset color).", { optional: true }),
    horizon: S.color("Color del horizonte (preset color).", { optional: true }),
    bottom: S.color("Color del suelo (preset color).", { optional: true }),
  },
  examples: [{ preset: "studio", strength: 0.6 }, { preset: "sky", sunElevation: 12, sunAzimuth: -60 }, { hour: 18.5, latitude: 40, day: 172 }, { preset: "sky", sunElevation: 45, sunPattern: { gobo: "leaves", scale: 3 } }, { sunElevation: 14, altitude: 3500, clouds: { amount: 0.4, heading: 70 } }, { sunElevation: -14, moon: { elevation: 30, azimuth: 150, phase: 0.8, size: 1.2 } }, { top: "#1c2a4a", horizon: "#c8b9a6", bottom: "#2a2622" }],
  run(tx, p) {
    const old = tx.scene.environment
    const colors = p.top !== undefined || p.horizon !== undefined || p.bottom !== undefined
    const timed = ["hour", "day", "latitude", "north", "longitude", "utc"].some((k) => p[k] !== undefined), solar = timed || p.sunElevation !== undefined || p.sunAzimuth !== undefined || p.haze !== undefined || p.sunSize !== undefined || p.sunPattern !== undefined || p.stars !== undefined || p.moon !== undefined || p.altitude !== undefined || p.polarizer !== undefined || p.belt !== undefined || p.clouds !== undefined
    if (!colors && !solar && p.preset === undefined && p.strength === undefined && p.rotation === undefined && p.image === undefined)
      throw new KultureError("bad_params", "Indica qué cambia del entorno: preset, strength, rotation, sunElevation, image o colores.", { example: { op: "scene.environment", preset: "soft" } })
    if (timed && (p.sunElevation !== undefined || p.sunAzimuth !== undefined)) throw new KultureError("bad_params", "El sol se pone por la hora (`hour`) o por su altura y su rumbo (`sunElevation`, `sunAzimuth`), no de las dos maneras.", { path: "hour", example: { op: "scene.environment", hour: 18.5, latitude: 40 } })
    const preset = p.preset ?? (p.image !== undefined ? "image" : solar ? "sky" : colors ? "color" : old.preset)
    if (solar && preset !== "sky") throw new KultureError("bad_params", `El sol y la bruma son del cielo físico, no de "${preset}".`, { path: "preset", example: { op: "scene.environment", preset: "sky", sunElevation: 25 } })
    const image = p.image ?? old.image ?? null
    if (preset === "image" && !image) throw new KultureError("bad_params", 'El entorno "image" necesita una foto: `image: "archivo.hdr"`.', { path: "image", example: { op: "scene.environment", image: "entornos/estudio.hdr" } })
    if (p.image !== undefined && !/\.(hdr|exr|tiff?)$/i.test(p.image)) throw new KultureError("bad_params", `"${p.image}" no guarda toda la luz.`, { path: "image", hint: "Se admiten .hdr y .exr (y .tif de 32 bits), en equirectangular. Un .jpg no vale: no guarda cuánto brilla cada luz." })
    if (p.image !== undefined) {
      // Que se entienda se mira ahora: si no, la escena se quedaría sin poder hacerse
      const { skyFile, skyPhoto } = createRequire(import.meta.url)("../io/skyphoto.ts") as typeof import("../io/skyphoto.ts"), full = skyFile(p.image)
      try {
        if (full) skyPhoto(full, p.image)
        else tx.warnings.push(`En proyectos/ no está "${p.image}": hasta que esté, la imagen no se puede hacer.`)
      } catch (e) {
        if (e instanceof KultureError) (e.details as { path?: string }).path = "image"
        throw e
      }
    }
    let sun = old.sun ?? null
    if (preset === "sky" && (solar || p.preset === "sky")) {
      const base = sun ?? sunOf(tx) ?? DEFAULT_SUN
      sun = { elevation: p.sunElevation ?? base.elevation, azimuth: p.sunAzimuth ?? base.azimuth, haze: p.haze ?? base.haze, size: p.sunSize ?? base.size }
      const pattern = patternOf(p.sunPattern, base.pattern, "sun")
      if (p.belt != null && !normalizeColor(p.belt)) throw new KultureError("bad_params", "`belt` es un color o null.", { path: "belt", received: p.belt })
      const altitude = p.altitude ?? base.altitude, polarizer = p.polarizer ?? base.polarizer, belt = p.belt === undefined ? base.belt : p.belt === null ? undefined : normalizeColor(p.belt), clouds = p.clouds === undefined ? base.clouds : cloudsOf(p.clouds, base.clouds)
      sun = { ...sun, ...(altitude ? { altitude } : {}), ...(polarizer ? { polarizer } : {}), ...(belt ? { belt } : {}), ...(clouds ? { clouds } : {}) }
      const night = nightOf(p.stars, p.moon, base.night, sun.elevation)
      if (night) sun = { ...sun, night }
      // Por la hora: de ella salen su altura y su rumbo, y se guarda para poder seguir por ahí. Dicho a mano, la hora ya no manda
      if (timed || (base.when && p.sunElevation === undefined && p.sunAzimuth === undefined)) sun = timedSun({ ...sun, when: { hour: p.hour ?? base.when?.hour ?? 12, day: p.day ?? base.when?.day ?? 80, latitude: p.latitude ?? base.when?.latitude ?? 40, north: p.north ?? base.when?.north ?? 180, ...Object.fromEntries((["longitude", "utc"] as const).flatMap((k) => { const v = p[k] ?? base.when?.[k]; return v === undefined ? [] : [[k, v]] })) } })
      if (pattern) lightTable({ ...DEFAULT_LIGHT, type: "sun", pattern }), (sun = { ...sun, pattern })
    }
    const environment = {
      ...old,
      preset, sun, image,
      strength: p.strength ?? old.strength,
      rotation: p.rotation ?? old.rotation,
      top: p.top ?? old.top, horizon: p.horizon ?? old.horizon, bottom: p.bottom ?? old.bottom,
    }
    tx.setScene({ environment })
    return { environment }
  },
})

/** Lee un fondo: color, { top, bottom }, "environment" o "transparent". */
export function readBackground(v: unknown, path = "background"): Background {
  if (v === "environment" || v === "transparent") return v
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const top = normalizeColor((v as any).top), bottom = normalizeColor((v as any).bottom)
    if (top && bottom) return { top, bottom }
  } else {
    const c = normalizeColor(v)
    if (c) return c
  }
  throw new KultureError("bad_params", `\`${path}\` no es un fondo válido.`, {
    path, received: v,
    hint: 'Un color ("#d9dce1", "navy"), un degradado { top, bottom }, "environment" (se ve el entorno) o "transparent".',
    example: { background: { top: "#46566b", bottom: "#1b212b" } },
  })
}

const LOOK_PARAMS = {
  contrast: S.num("Contraste: 1 sin tocar, 1.3 marcado.", { optional: true, min: 0.2, max: 3 }),
  saturation: S.num("Viveza del color: 1 sin tocar, 0 blanco y negro.", { optional: true, min: 0, max: 3 }),
  warmth: S.num("Calidez: 0 sin tocar, 0.5 ámbar de atardecer, −0.5 azulada.", { optional: true, min: -1, max: 1 }),
  tint: S.num("Tinte: 0 sin tocar, −0.3 algo verdoso, 0.3 algo magenta. El otro eje del balance de blancos.", { optional: true, min: -1, max: 1 }),
  faded: S.num("Sombras lavadas: lo oscuro pierde color, como en una película. 0 nada, 0.4 de cine, 1 sombras grises.", { optional: true, min: 0, max: 1 }),
  lift: S.num("Negros levantados: la luz que se esparce dentro de un objetivo de verdad. 0 nada, 0.02 se nota, 0.08 lavada. Con más `contrast` lo demás guarda su fuerza.", { optional: true, min: 0, max: 0.2 }),
  vivid: S.num("Cuánto se libran de `saturation` los colores ya puros, de 0 a 1: con saturation 0.6 la nieve o la piel se apagan, y con vivid 0.3 la chaqueta naranja sigue viva. Sin `saturation` no hace nada.", { optional: true, min: 0, max: 1 }),
  bloom: S.num("Resplandor alrededor de lo muy brillante (lámparas, reflejos, sol): 0 nada, 0.3 natural, 1 de ensueño.", { optional: true, min: 0, max: 1 }),
  vignette: S.num("Esquinas más oscuras: 0 nada, 0.3 discreta.", { optional: true, min: 0, max: 1 }),
}
const LOOK_KEYS = Object.keys(LOOK_PARAMS)

function sceneSummary(s: SceneSettings) {
  const look = Object.fromEntries(LOOK_KEYS.map((k) => [k, (s as Record<string, any>)[k]]).filter(([k, v]) => v !== (DEFAULT_SCENE as Record<string, any>)[k as string]))
  return { exposure: s.exposure, tone: s.tone, ...look, background: s.background, floor: s.floor, ...(s.floorHeight !== null ? { floorHeight: s.floorHeight } : {}), camera: s.camera, aspect: r3(s.aspect), ...(s.fog ? { fog: s.fog } : {}), ...(s.aerial ? { aerial: s.aerial } : {}), ...(s.drawn ? { drawn: s.drawn } : {}) }
}

defineOp({
  name: "scene.set",
  label: "Ajustar escena",
  summary: "Ajustes de la imagen final: exposición (número de pasos o \"auto\"), curva (agx natural, la de Blender; neutral deja el color exacto del material; filmic da contraste), fondo (color, { top, bottom }, \"environment\" o \"transparent\"), suelo que recoge sombras, cámara activa y proporción.",
  params: {
    exposure: S.any('Pasos de exposición (+1 duplica la luz) o "auto".', { optional: true }),
    tone: S.enum([...TONES], "Curva de la imagen: agx (natural, por defecto), neutral (color exacto, catálogo) o filmic (contraste de cine).", { optional: true }),
    ...LOOK_PARAMS,
    background: S.any('Fondo: color, { top, bottom }, "environment" o "transparent". No ilumina.', { optional: true }),
    floor: S.enum(["shadow", "none"], "shadow: suelo invisible que recoge las sombras; none: sin suelo.", { optional: true }),
    floorHeight: S.any("Altura del suelo en metros, o null para el punto más bajo de la escena.", { optional: true, nullable: true }),
    camera: S.any("Id de la cámara activa, o null para que el render encuadre solo.", { optional: true, names: "object", nullable: true }),
    aspect: S.any('Proporción de la imagen: "4:3", "16:9", "1:1", "3:4" o un número (ancho/alto).', { optional: true }),
    drawn: S.any("Cómo se DIBUJA la escena (render { drawn: true }): { sun: hacia la luz, tint, dusk, rim, ink: grosor de la línea en píxeles, near, crease, fine, finish: el acabado }. null lo quita. Ver help { topic: 'drawn' }.", { optional: true, nullable: true }),
  },
  examples: [{ background: "#1f3a5f", exposure: 0.5 }, { aspect: "16:9", tone: "filmic" }, { contrast: 1.2, warmth: 0.2, bloom: 0.3, vignette: 0.3 }],
  run(tx, p) {
    const patch: { -readonly [K in keyof SceneSettings]?: SceneSettings[K] } = {}
    if (p.exposure !== undefined) {
      if (p.exposure !== "auto" && (typeof p.exposure !== "number" || !Number.isFinite(p.exposure) || Math.abs(p.exposure) > 20))
        throw new KultureError("bad_params", '`exposure` es un número de pasos (entre −20 y 20) o "auto".', { path: "exposure", received: p.exposure, example: { exposure: 0.5 } })
      patch.exposure = p.exposure
    }
    if (p.tone !== undefined) patch.tone = p.tone
    for (const k of LOOK_KEYS) if (p[k] !== undefined) (patch as Record<string, unknown>)[k] = p[k]
    if (p.background !== undefined) patch.background = readBackground(p.background)
    if (p.floor !== undefined) patch.floor = p.floor
    if ("floorHeight" in p && p.floorHeight !== undefined) {
      if (p.floorHeight !== null && (typeof p.floorHeight !== "number" || !Number.isFinite(p.floorHeight))) throw new KultureError("bad_params", "`floorHeight` es una altura en metros o null.", { path: "floorHeight" })
      patch.floorHeight = p.floorHeight
    }
    if (p.drawn !== undefined) patch.drawn = p.drawn === null ? undefined : joinSheet(tx.state.scene.drawn, readSheet(p.drawn))
    if (p.camera !== undefined) patch.camera = p.camera === null ? null : cameraObj(tx, String(p.camera)).id
    if (p.aspect !== undefined) {
      const a = parseAspect(p.aspect)
      if (a === null) throw new KultureError("bad_params", `Proporción no válida: ${JSON.stringify(p.aspect)}.`, { path: "aspect", hint: 'Usa "4:3", "16:9", "1:1", "3:4", "9:16" o un número entre 0.2 y 5 (ancho/alto).' })
      patch.aspect = a
    }
    if (!Object.keys(patch).length) throw new KultureError("bad_params", "Indica al menos un ajuste: exposure, tone, contrast, saturation, warmth, tint, faded, lift, vivid, bloom, vignette, background, floor, floorHeight, camera, aspect o drawn.", { example: { op: "scene.set", background: "#1f3a5f" } })
    return sceneSummary(tx.setScene(patch))
  },
})

/** Degradado de fondo a partir de un color: algo más claro arriba y más oscuro abajo. */
function backdrop(hex: string): { top: string; bottom: string } {
  const n = parseInt(hex.slice(1), 16)
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  const mix = (k: number, to: number) => "#" + c.map((v) => Math.round(v + (to - v) * k).toString(16).padStart(2, "0")).join("")
  return { top: mix(0.14, 255), bottom: mix(0.32, 0) }
}

defineOp({
  name: "scene.studio",
  label: "Montar estudio",
  summary: "La foto de producto en un paso: pone un fondo en degradado del color pedido, el suelo que recoge sombras, encuadra el objetivo desde la vista pedida, monta las luces para ESA vista y deja la cámara activa. Se puede repetir sin duplicar nada. Después: render {}.",
  params: {
    target: S.refs("Qué se fotografía (por defecto, todo lo visible menos el suelo).", { optional: true }),
    backdrop: S.color("Color del fondo.", { default: "#d9dce1" }),
    rig: S.any("Montaje de luces (product, three-point, soft, dramatic, outdoor) o false para no tocar las luces.", { optional: true }),
    view: placeParams.view,
    azimuth: placeParams.azimuth,
    elevation: placeParams.elevation,
    lens: S.num("Focal en mm.", { default: 85, min: 8, max: 600 }),
    fill: S.num("Fracción del encuadre que ocupa el objetivo.", { default: 0.8, min: 0.1, max: 1 }),
    level: S.num("Multiplica la luz del montaje.", { optional: true, min: 0 }),
  },
  examples: [{ target: "pieza", backdrop: "#1f3a5f" }, { backdrop: "white", rig: "soft", azimuth: 20, elevation: 15 }],
  run(tx, p) {
    const background = backdrop(p.backdrop)
    tx.setScene({ background, floor: "shadow" })
    const camera = frame(tx, p)
    const out: Record<string, unknown> = { camera, background }
    if (p.rig !== false) {
      if (p.rig !== undefined && typeof p.rig !== "string") throw new KultureError("bad_params", "`rig` es el nombre de un montaje o false.", { path: "rig", hint: `Montajes: ${Object.keys(RIGS).join(", ")}.` })
      const [az] = viewAngles(p, [35, 22])
      Object.assign(out, rig(tx, { target: p.target, azimuth: az, level: p.level }, p.rig ?? "product"))
    }
    return out
  },
})
