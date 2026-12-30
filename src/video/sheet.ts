// La hoja de fotogramas: un plano corto con todos sus fotogramas en una sola imagen, uno detrás de otro, para pegarla en un juego. Con el fondo transparente y,
// si se dice de qué, solo eso, visto de frente, recortado a lo que ocupa y sin perspectiva: así quien la ponga sabe cuánto mide y dónde pisa.

import { type Box, type Vec3, boxGrow, boxValid, emptyBox, m4, r3 } from "../math/vec.ts"
import { type Obj, type State, descendants, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { DEFAULT_CAMERA } from "../core/scene.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { between } from "../gas/film.ts"

export type Tiles = { readonly columns: number; readonly rows: number; /** Metros que abarca cada cuadro, si se ha encuadrado aquí: ancho y alto; y a qué altura de él, de abajo arriba, está el suelo de lo que sale. */ readonly metres?: readonly [number, number]; readonly base?: number }
export type SheetAsk = { state: State; camera: string | null; video: Record<string, unknown>; aspect: number | null; tiles: (frames: number) => Tiles; count: number }

const KEYS = ["columns", "frames", "of", "elevation"], EXAMPLE = { video: { sheet: { of: "bum", frames: 64 } }, width: 256, file: "bum.png" }
const EYE = "(hoja)"
/** Lee `video.sheet` y prepara la escena: qué sale, por dónde se mira y a cuántos fotogramas por segundo. `eyed`: ya se ha dicho una cámara o una vista. */
export function readSheetAsk(state: State, video: Record<string, unknown>, eyed: boolean): SheetAsk {
  const { sheet, ...rest } = video, q = (sheet === true ? {} : typeof sheet === "number" ? { frames: sheet } : sheet) as Record<string, unknown>
  const bad = (path: string, message: string): never => { throw new KultureError("bad_params", message, { path: `video.sheet${path ? `.${path}` : ""}`, received: path ? q?.[path] : sheet, example: EXAMPLE }) }
  if (!q || typeof q !== "object" || Array.isArray(q)) return bad("", "`video.sheet` es true, cuántos fotogramas, o { frames, columns, of, elevation }.")
  for (const k of Object.keys(q)) if (!KEYS.includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "video.sheet.${k}".`, { path: `video.sheet.${k}`, hint: `Lleva ${KEYS.join(", ")}.${suggest(k, KEYS)}`, example: EXAMPLE })
  for (const k of ["turntable", "cuts", "fade", "sound", "fps"]) if (rest[k] !== undefined) throw new KultureError("bad_params", `En una hoja de fotogramas no va \`${k}\`.`, { path: `video.${k}`, hint: k === "fps" ? "Los fotogramas por segundo salen de `sheet.frames` y de lo que dura (from, to)." : "Rueda el vídeo aparte.", example: EXAMPLE })
  const whole = (v: unknown, a: number, b: number): boolean => Number.isInteger(v) && (v as number) >= a && (v as number) <= b, count = (q.frames ?? 64) as number, columns = (q.columns ?? Math.ceil(Math.sqrt(count))) as number
  if (!whole(count, 2, 256)) return bad("frames", "`frames` es cuántos fotogramas lleva la hoja, de 2 a 256: 64 en 8 × 8, 16 en 4 × 4.")
  if (!whole(columns, 1, 64) || columns > count) return bad("columns", "`columns` son los fotogramas que van en cada fila.")
  if (q.elevation !== undefined && !(typeof q.elevation === "number" && Math.abs(q.elevation) <= 90)) return bad("elevation", "`elevation` son los grados desde los que se mira: 0 de frente, 90 desde arriba.")
  const tiles = (box?: { size: readonly [number, number]; base: number }) => (frames: number): Tiles => ({ columns, rows: Math.ceil(frames / columns), ...(box ? { metres: box.size.map(r3) as [number, number], base: r3(box.base) } : {}) })
  if (q.of === undefined) return { state, camera: null, video: rest, aspect: null, tiles: tiles(), count }
  // Solo eso: lo demás deja de verse, y el suelo que recoge sombras también. Las luces se quedan
  const asked = (Array.isArray(q.of) ? q.of : [q.of]).map((id) => { const o = typeof id === "string" ? state.objects.get(id) : undefined; if (!o) return bad("of", `No hay nada que se llame ${JSON.stringify(id)}.`); return o }), keep = new Set(asked.flatMap((o) => [o.id, ...descendants(state, o.id).map((x) => x.id)])), objects = new Map(state.objects)
  for (const o of objects.values()) if (!keep.has(o.id) && (o.kind === "mesh" || o.kind === "particles" || o.volume || o.curve) && isShown(state, o)) objects.set(o.id, { ...o, off: true })
  let alone: State = { ...state, objects, scene: { ...state.scene, floor: "none", fog: null, drift: null, titles: [] } }
  // De cuándo a cuándo: si no se dice, mientras haya algo que ver
  const films = asked.flatMap((o) => (o.volume?.film ? [o.volume.film] : []))
  if (rest.from === undefined && rest.to === undefined && rest.seconds === undefined && films.length) { const f = films[0]; Object.assign(rest, { from: f.start, to: f.start + (f.loop ? f.frames.length : f.frames.length - 1) / f.fps }) }
  if (eyed) return { state: alone, camera: null, video: rest, aspect: null, tiles: tiles(), count }
  const from = (typeof rest.from === "number" ? rest.from : 0), to = (typeof rest.to === "number" ? rest.to : typeof rest.seconds === "number" ? from + rest.seconds : Math.max(from + 0.1, timeLength(state))), box = emptyBox()
  for (let i = 0; i < 24; i++) { const s = stateAtTime(alone, from + ((to - from) * i) / 23), t = from + ((to - from) * i) / 23; for (const id of keep) { const o = s.objects.get(id), b = o && occupied(s, o, t); if (b && boxValid(b)) (boxGrow(box, b.min), boxGrow(box, b.max)) } }
  if (!boxValid(box)) return bad("of", "Eso no ocupa nada en ese rato.")
  const steep = (((q.elevation as number | undefined) ?? 0) * Math.PI) / 180, mid: Vec3 = [0, 1, 2].map((c) => (box.min[c] + box.max[c]) / 2) as Vec3, d = box.max.map((v, c) => v - box.min[c]) as Vec3
  // De frente, desde −Y. Lo que ocupa a lo ancho y a lo alto en la imagen, con un margen
  const wide = Math.max(d[0], 1e-3) * 1.08, tall = Math.max(d[2] * Math.abs(Math.cos(steep)) + d[1] * Math.abs(Math.sin(steep)), 1e-3) * 1.08, far = Math.hypot(...d) * 2 + 1, back: Vec3 = [0, -Math.cos(steep), Math.sin(steep)], aspect = Math.min(4, Math.max(0.25, wide / tall)), size: [number, number] = wide / tall > aspect ? [wide, wide / aspect] : [tall * aspect, tall]
  const eye: Obj = { id: EYE, name: EYE, kind: "camera", parent: null, t: [mid[0], mid[1] + back[1] * far, mid[2] + back[2] * far], r: [90 - ((q.elevation as number | undefined) ?? 0), 0, 0], s: [1, 1, 1], visible: true, modifiers: [], materials: [], smooth: 30, tags: [], by: "", rev: 0, meshRev: 0, camera: { ...DEFAULT_CAMERA, ortho: Math.max(...size) } }
  alone = { ...alone, objects: new Map([...objects, [EYE, eye]]) }
  // El suelo de lo que sale, en el cuadro: con él se posa donde toca
  const foot = 0.5 + ((box.min[2] - mid[2]) * Math.cos(steep)) / size[1]
  return { state: alone, camera: EYE, video: rest, aspect: size[0] / size[1], tiles: tiles({ size, base: foot }), count }
}
/** Lo que ocupa de verdad algo en un momento: de una simulación, solo el trozo de su caja en el que hay algo. */
function occupied(state: State, o: Obj, t: number): Box | null {
  const film = o.volume?.film
  if (!film) return o.kind === "mesh" || o.kind === "particles" || o.volume ? worldBox(state, o) : null
  const at = between(film, t), f = at && film.frames[at.i]
  if (!f?.bytes) return null
  const w = worldMatrix(state, o), box = emptyBox(), size = o.volume!.size
  for (let i = 0; i < 8; i++) boxGrow(box, m4.point(w, [0, 1, 2].map((c) => ((f.lo[c] + ((i >> c) & 1) * f.n[c]) / film.cells[c] - (c < 2 ? 0.5 : 0)) * size[c]) as Vec3))
  return box
}
/** Junta los fotogramas, de izquierda a derecha y de arriba abajo. Cada uno, RGBA de 8 bits. */
export function joinTiles(frames: readonly Uint8Array[], width: number, height: number, { columns, rows }: Tiles): Uint8Array {
  const out = new Uint8Array(width * columns * height * rows * 4), line = width * columns * 4
  frames.forEach((px, i) => { const x = (i % columns) * width * 4, y = Math.floor(i / columns) * height; for (let r = 0; r < height; r++) out.set(px.subarray(r * width * 4, (r + 1) * width * 4), (y + r) * line + x) })
  return out
}
