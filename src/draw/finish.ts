// El acabado de un dibujo: lo que en un anime se hace en la composición, después de dibujar y pintar (`finish`, dentro de `drawn`). Aquí está qué se puede pedir y cómo
// se entiende; quien lo hace es lab.ts, en la tarjeta.

import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, type State, descendants, idOf, worldBox } from "../core/doc.ts"
import { expandIds } from "../core/families.ts"
import type { PackedCamera } from "../render/types.ts"
import { type Box, type Vec3, boxUnion } from "../math/vec.ts"
import { hexToLinear } from "../tex/color.ts"
import { CHOICE, COLOR, GROUP, NUMBER, PLACE, type Rule, SPOT } from "./read.ts"

/** Un sitio de la imagen, de 0 a 1, o el objeto que está ahí. */
type Spot = readonly [number, number] | string
type Rgb = [number, number, number]
/** El acabado, tal como se pide. Todo opcional: lo que no se dice no se hace. */
export type Finish = {
  focus?: number | string | readonly string[] | null; sharp?: number | null; blur?: number
  haze?: { color?: string; near?: number; far?: number; amount?: number } | null
  shade?: { from?: Spot; color?: string; size?: number; amount?: number } | null
  light?: { from?: Spot; color?: string; size?: number; amount?: number } | null
  glow?: number; diffusion?: number
  air?: { top?: string; bottom?: string; amount?: number; subject?: number; blend?: "multiply" | "screen" } | null
  grade?: { shadows?: string; mids?: string; highs?: string } | null
  split?: number; vignette?: number; grain?: number
  brush?: number; vivid?: number
  flare?: { from?: Spot; color?: string; size?: number; amount?: number; rays?: number; ghosts?: number; turn?: number } | null
}
const part = (what: string): Rule => ({ kind: NUMBER, lo: 0, hi: 1, what }), from = (what: string): Rule => ({ kind: SPOT, lo: -2, hi: 3, what })
/** En el orden en que se hacen. */
export const FINISH_RULES: Readonly<Record<keyof Finish, Rule>> = {
  focus: { kind: PLACE, off: null, what: "lo que sale nítido: metros desde la cámara, o el id de un objeto (o varios, o \"abrigo*\"), y entonces lo sigue" },
  sharp: { kind: NUMBER, off: null, lo: 0, hi: 1e6, what: "metros que siguen nítidos por delante y por detrás del foco (una décima parte de la distancia; con un objeto, lo que él ocupa)" },
  blur: { kind: NUMBER, lo: 0, hi: 60, what: "desenfoque de lente de lo que no está en el foco: el radio del círculo en que se convierte una luz muy lejana, en píxeles de una imagen de 1080 de alto. 3 a 6, un plano general; 12 a 30, un primer plano (0)" },
  haze: {
    kind: GROUP, off: null, what: "bruma: lo que está lejos se va hacia su color", inside: {
      color: { kind: COLOR, what: "el del aire. Hace falta" },
      near: { kind: NUMBER, lo: 0, hi: 1e7, what: "metros a los que empieza (0)" },
      far: { kind: NUMBER, lo: 0, hi: 1e7, what: "metros a los que llega a `amount`. Hace falta" },
      amount: part("cuánto tapa a esa distancia (0.5)"),
    },
  },
  shade: {
    kind: GROUP, off: null, what: "degradado de sombra sobre lo que está en el foco, para que no sea plano: de limpio en `from` a oscuro al otro lado", inside: {
      from: from("de dónde viene la luz, en la imagen ([0.5, 0], arriba)"),
      color: { kind: COLOR, what: "a qué tira la sombra: se multiplica (#20233c)" },
      size: { kind: NUMBER, lo: 0.05, hi: 5, what: "a qué distancia de `from` está entera, en altos de imagen (1)" },
      amount: part("cuánto oscurece (0.5)"),
    },
  },
  air: {
    kind: GROUP, off: null, what: "un degradado de color sobre toda la imagen", inside: {
      top: { kind: COLOR, what: "arriba (sin él, no hace nada ahí)" },
      bottom: { kind: COLOR, what: "abajo (sin él, no hace nada ahí)" },
      amount: part("cuánto (0.5)"),
      subject: part("qué parte de eso le toca a lo que está en el foco: 0, el degradado va solo sobre lo demás, y lo enfocado se despega (1)"),
      blend: { kind: CHOICE, among: ["multiply", "screen"], what: "multiply oscurece y tiñe; screen aclara (multiply)" },
    },
  },
  light: {
    kind: GROUP, off: null, what: "una luz que se derrama desde un sitio de la imagen (la luna, una ventana) y lava los bordes oscuros que tiene cerca", inside: {
      from: from("dónde está; con el id de un objeto (\"luna\"), la luz lo sigue aunque se mueva la cámara. Hace falta"),
      color: { kind: COLOR, what: "su color (#cfdcff)" },
      size: { kind: NUMBER, lo: 0.01, hi: 5, what: "a qué distancia se queda en la mitad, en altos de imagen (0.35)" },
      amount: part("su fuerza (0.35)"),
    },
  },
  brush: part("pincelada: los detalles menudos se juntan en toques de color que siguen las formas, como pintados. 0.3 a 0.6 (0)"),
  flare: {
    kind: GROUP, off: null, what: "el sol dentro de la imagen: su resplandor, su estrella y los reflejos que deja en la lente. Se apaga cuando algo lo tapa", inside: {
      from: from("dónde está; sin decirlo, en el sol del cielo pintado (`paint.sky.sun`)"),
      color: { kind: COLOR, what: "su color (#fff6e0)" },
      size: { kind: NUMBER, lo: 0.05, hi: 6, what: "lo grande que es: 1, una estrella de un cuarto de alto (1)" },
      amount: part("su fuerza (0.6)"),
      rays: { kind: NUMBER, lo: 0, hi: 24, what: "puntas de la estrella (6)" },
      ghosts: part("los círculos de color que cruzan la imagen (0.5)"),
      turn: { kind: NUMBER, lo: -360, hi: 360, what: "grados que gira la estrella (12)" },
    },
  },
  glow: part("resplandor alrededor de lo que emite (materiales con emissive). Manda sobre `bloom` (0)"),
  diffusion: part("filtro difusor: la imagen emborronada y sumada sobre sí misma, sobre todo lo claro. 0.15 a 0.35 (0)"),
  grade: {
    kind: GROUP, off: null, what: "etalonado: hacia qué color se van las sombras, los medios y las luces, sin cambiar lo claras que son. Cuanto más vivo el color, más tiñe; un gris no hace nada", inside: {
      shadows: { kind: COLOR, what: "las sombras" }, mids: { kind: COLOR, what: "los medios" }, highs: { kind: COLOR, what: "las luces" },
    },
  },
  vivid: { kind: NUMBER, lo: -1, hi: 1.5, what: "viveza: más, colores más vivos, sobre todo los apagados; −1, en gris (0)" },
  split: { kind: NUMBER, lo: 0, hi: 12, what: "los colores se separan hacia las esquinas, como en una lente: píxeles en la esquina, en una imagen de 1080 de alto. 1 ya se nota (0)" },
  vignette: part("esquinas más oscuras. 0.3 es discreta (0)"),
  grain: part("grano fino, distinto en cada segundo (`time`) y siempre igual en el mismo. 0.15 a 0.3 (0)"),
}
const GROUPS = Object.entries(FINISH_RULES).filter(([, r]) => r.kind === GROUP).map(([k]) => k as "haze" | "shade" | "light" | "air" | "grade" | "flare")

/** Un acabado con otro por encima, de uno en uno, también dentro de cada grupo. null: ninguno. */
export function withFinish(old: Finish | null | undefined, asked: Finish | null): Finish | null {
  if (!asked) return null
  const out: Record<string, unknown> = { ...old, ...asked }
  for (const k of GROUPS) if (asked[k] && old?.[k]) out[k] = { ...old[k], ...asked[k] }
  for (const k of Object.keys(out)) if (out[k] === null || out[k] === undefined) delete out[k]
  return out as Finish
}
/** El mismo, si no le falta nada de lo que no se puede adivinar. */
export function whole(f: Finish, path = "drawn.finish"): Finish {
  const need = (group: "haze" | "light", key: string, example: object): void => {
    if (f[group] && (f[group] as Record<string, unknown>)[key] === undefined) throw new KultureError("bad_params", `A \`${path}.${group}\` le falta \`${key}\`: ${FINISH_RULES[group].inside![key].what.replace(/\. Hace falta$/, "")}.`, { path: `${path}.${group}.${key}`, example: { drawn: { finish: { [group]: example } } } })
  }
  need("haze", "color", { color: "#6f82b8", far: 400 })
  need("haze", "far", { color: "#6f82b8", far: 400 })
  need("light", "from", { from: [0.55, 0.2], color: "#cfdcff" })
  if (f.haze && f.haze.far! <= (f.haze.near ?? 0)) throw new KultureError("bad_params", `En \`${path}.haze\`, \`far\` va más lejos que \`near\`.`, { path: `${path}.haze.far`, received: f.haze.far, example: { drawn: { finish: { haze: { color: "#6f82b8", near: 20, far: 400 } } } } })
  return f
}

const linear = (hex: string): Rgb => { const c: Rgb = [0, 0, 0]; hexToLinear(hex, c); return c }
const shown = (hex: string): Rgb => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] }
/** Lo que un color tira hacia algún lado: la mitad de lo que se aparta del gris igual de claro. */
const pull = (hex: string | undefined): Rgb => { if (!hex) return [0, 0, 0]; const c = shown(hex), l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; return [0.5 * (c[0] - l), 0.5 * (c[1] - l), 0.5 * (c[2] - l)] }

/** El acabado resuelto, en números para la tarjeta. Los colores de lo que se hace con luz, en lineal; los de lo que se pinta encima, como se ven. */
export type Look = {
  /** Entre qué distancias está nítido, y lo que tarda en dejar de contar como enfocado. null: todo lo está. */
  focus: { near: number; far: number; fade: number } | null
  blur: number
  haze: { color: Rgb; near: number; far: number; amount: number } | null
  shade: { from: readonly [number, number]; color: Rgb; size: number; amount: number } | null
  light: { from: readonly [number, number]; color: Rgb; size: number; amount: number } | null
  glow: number; diffusion: number
  air: { top: Rgb; bottom: Rgb; amount: number; subject: number; screen: boolean } | null
  grade: { shadows: Rgb; mids: Rgb; highs: Rgb } | null
  split: number; vignette: number; grain: number; brush: number; vivid: number
  flare: { at: readonly [number, number]; color: Rgb; size: number; amount: number; rays: number; ghosts: number; turn: number } | null
}

/** ¿Hace algo? Con todo a cero, la imagen tiene que salir como si no se hubiera pedido nada. */
function acts(f: Finish): boolean {
  const tints = f.grade ? [f.grade.shadows, f.grade.mids, f.grade.highs].flatMap(pull) : []
  return !!(f.blur || f.glow || f.diffusion || f.split || f.vignette || f.grain || f.brush || f.vivid) || [f.haze, f.shade, f.light, f.air, f.flare].some((g) => g && g.amount !== 0) || tints.some((v) => Math.abs(v) > 1e-6)
}
/** Hasta dónde mira un píxel a su alrededor, en una imagen de ese alto: lo que un trozo suelto tiene que dibujar de más para salir igual que en la imagen entera. */
export const marginOf = (f: Finish, height: number): number => (acts(f) ? Math.ceil((height / 1080) * Math.max(1.5 * (f.blur ?? 0) + 2, f.light && f.focus ? 30 : 0, f.diffusion ? 100 : 0, f.glow ? 160 : 0, f.split ?? 0, f.brush ? 14 : 0)) : 0)

/** Lo que ocupa algo, con lo que cuelga de ello: unos huesos no ocupan nada, pero el personaje entero cuelga de ellos. */
function boxOf(state: State, o: Obj): Box {
  return o.kind === "mesh" ? worldBox(state, o) : descendants(state, o.id).filter((c) => c.visible).reduce((box, c) => boxUnion(box, worldBox(state, c)), worldBox(state, o))
}
/** Entre qué distancias a la cámara están unos objetos. */
function reachOf(state: State, camera: PackedCamera, names: readonly string[], path: string): [number, number] {
  let near = Infinity, far = 0
  for (const id of new Set(names.flatMap((n) => expandIds(n, state.objects) ?? [idOf(state.objects, n)]))) {
    const o = state.objects.get(id), all = [...state.objects.keys()]
    if (!o) throw new KultureError("not_found", `No existe "${id}", lo que tenía que salir nítido.`, { path, hint: `\`focus\` son metros desde la cámara o el id de un objeto.${suggest(id, all)}` })
    const { min, max } = boxOf(state, o), { eye, forward } = camera
    if (min[0] > max[0]) continue
    // Con perspectiva se mide desde el ojo; sin ella, desde el plano de la imagen
    const flat = (p: readonly number[]): number => (p[0] - eye[0]) * forward[0] + (p[1] - eye[1]) * forward[1] + (p[2] - eye[2]) * forward[2]
    const corners = Array.from({ length: 8 }, (_, i) => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]])
    near = Math.min(near, camera.ortho ? Math.min(...corners.map(flat)) : Math.hypot(...eye.map((e, c) => Math.max(min[c] - e, e - max[c], 0))))
    far = Math.max(far, ...corners.map((p) => (camera.ortho ? flat(p) : Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]))))
  }
  if (!(far > 0)) throw new KultureError("bad_params", `Lo que tenía que salir nítido (${names.join(", ")}) ${near === Infinity ? "no ocupa nada" : "está detrás de la cámara"}.`, { path, hint: "`focus` son metros desde la cámara o el id de un objeto con forma." })
  return [Math.max(0, near), far]
}

/** El sitio de la imagen entera donde cae un objeto. null: detrás de la cámara. */
function seat(state: State, camera: PackedCamera, name: string, path: string): readonly [number, number] | null {
  const o = state.objects.get(idOf(state.objects, name)), { eye, forward, right, up, crop } = camera, [sx, sy] = camera.shift ?? [0, 0]
  if (!o) throw new KultureError("not_found", `No existe "${name}", de donde tenía que venir la luz.`, { path, hint: `\`from\` es [x, y] en la imagen, de 0 a 1, o el id de un objeto.${suggest(name, [...state.objects.keys()])}` })
  const { min, max } = boxOf(state, o), d = min[0] <= max[0] ? eye.map((e, c) => (min[c] + max[c]) / 2 - e) : null
  if (!d) throw new KultureError("bad_params", `"${name}" no ocupa ningún sitio.`, { path, hint: "`from` es [x, y] en la imagen, de 0 a 1, o el id de un objeto con forma." })
  const along = (a: readonly number[]): number => d[0] * a[0] + d[1] * a[1] + d[2] * a[2], z = camera.ortho ? 1 : along(forward)
  return along(forward) <= 0 ? null : [0.5 + (0.5 * along(right) * (crop?.w ?? 1)) / z / camera.tanX - sx / 2, 0.5 - (0.5 * along(up) * (crop?.h ?? 1)) / z / camera.tanY + sy / 2]
}

/** Dónde cae en la imagen algo que está en el cielo, en esa dirección. null: detrás. `fisheye`: grados de alto de un ojo de pez; 0, la lente de siempre. */
export function onSky(to: Vec3, fisheye: number, { forward, right, up, tanX, tanY, crop, shift }: PackedCamera): readonly [number, number] | null {
  const along = (a: readonly number[]): number => to[0] * a[0] + to[1] * a[1] + to[2] * a[2], z = along(forward), x = along(right), y = along(up), wide = tanX / (crop?.w ?? 1), high = tanY / (crop?.h ?? 1)
  if (fisheye > 0) { const r = Math.hypot(x, y) || 1e-9, a = Math.atan2(r, z) / ((fisheye * Math.PI) / 360); return [0.5 + (0.5 * a * x * high) / r / wide, 0.5 - (0.5 * a * y) / r] }
  return z <= 0 ? null : [0.5 + (0.5 * x) / z / wide - (shift?.[0] ?? 0) / 2, 0.5 - (0.5 * y) / z / high + (shift?.[1] ?? 0) / 2]
}
/** Entiende un acabado para esta cámara. null: no hay nada que hacer, y la imagen sale como si no se hubiera pedido. `bloom`: el de la escena. */
export function lookOf(f: Finish | null | undefined, state: State, camera: PackedCamera, bloom: number, path = "drawn.finish", sun: { to: Vec3; fisheye: number } | null = null): Look | null {
  if (!f) return null
  whole(f, path)
  const some = <T extends { amount: number }>(x: T | null): T | null => (x && x.amount > 0 ? x : null), { haze, shade, light, air, grade } = f
  const blur = f.blur ?? 0
  if (blur > 0 && f.focus === undefined) throw new KultureError("bad_params", "Para desenfocar hay que decir qué sale nítido.", { path: `${path}.focus`, hint: "`focus`: metros desde la cámara, o el id de un objeto.", example: { drawn: { finish: { focus: 4.5, blur } } } })
  let focus: Look["focus"] = null
  if (f.focus !== undefined && f.focus !== null) {
    const [a, b] = typeof f.focus === "number" ? [f.focus, f.focus] : reachOf(state, camera, typeof f.focus === "string" ? [f.focus] : f.focus, `${path}.focus`), room = f.sharp ?? (typeof f.focus === "number" ? 0.1 * f.focus : 0)
    focus = { near: Math.max(0, a - room), far: b + room, fade: Math.max(1e-3, 0.5 * (b - a) + room, 0.05 * b) }
  }
  if (!acts(f)) return null
  const tints = grade && { shadows: pull(grade.shadows), mids: pull(grade.mids), highs: pull(grade.highs) }
  const spot = (from: Spot, group: string): readonly [number, number] | null => (typeof from === "string" ? seat(state, camera, from, `${path}.${group}.from`) : from), { flare } = f, blaze = flare && (flare.from !== undefined ? spot(flare.from, "flare") : sun && onSky(sun.to, sun.fisheye, camera)), shone = light && spot(light.from!, "light"), dim = shade && spot(shade.from ?? [0.5, 0], "shade")
  return {
    focus, blur: focus ? blur : 0,
    haze: some(haze ? { color: linear(haze.color!), near: haze.near ?? 0, far: haze.far!, amount: haze.amount ?? 0.5 } : null),
    shade: some(shade && dim ? { from: dim, color: shown(shade.color ?? "#20233c"), size: shade.size ?? 1, amount: shade.amount ?? 0.5 } : null),
    light: some(light && shone ? { from: shone, color: shown(light.color ?? "#cfdcff"), size: light.size ?? 0.35, amount: light.amount ?? 0.35 } : null),
    glow: f.glow ?? bloom, diffusion: f.diffusion ?? 0,
    air: some(air ? { top: shown(air.top ?? (air.blend === "screen" ? "#000000" : "#ffffff")), bottom: shown(air.bottom ?? (air.blend === "screen" ? "#000000" : "#ffffff")), amount: air.amount ?? 0.5, subject: air.subject ?? 1, screen: air.blend === "screen" } : null),
    grade: tints ?? null,
    split: f.split ?? 0, vignette: f.vignette ?? 0, grain: f.grain ?? 0, brush: f.brush ?? 0, vivid: f.vivid ?? 0,
    flare: some(flare && blaze ? { at: blaze, color: linear(flare.color ?? "#fff6e0"), size: flare.size ?? 1, amount: flare.amount ?? 0.6, rays: Math.round(flare.rays ?? 6), ghosts: flare.ghosts ?? 0.5, turn: ((flare.turn ?? 12) * Math.PI) / 180 } : null),
  }
}
