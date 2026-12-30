// Las fotos en el disco: encontrarlas por su nombre, saber qué mapa es cada archivo y tenerlas preparadas. En el documento queda
// la ruta (dentro de proyectos/) y la medida, nunca los píxeles. La que lee un hilo del motor les vale a los demás sin copiarla.

import { UDIM, sewnFile, tilesAt } from "./udim.ts"
import { createHash } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, extname, isAbsolute, join, relative, resolve, sep, dirname } from "node:path"
import { KultureError, suggest } from "../core/errors.ts"
import { outside, stampWith } from "../core/outside.ts"
import { FORMATS, READABLE, readImage } from "../io/image.ts"
import { type PackInput, type PhotoData, packPhoto } from "./photo.ts"
import { type Job, batchOf, packMany, packed } from "./many.ts"
import { share } from "../side/pool.ts"
import { photoKey, photosOf } from "./ir.ts"
import type { PhotoMaps } from "./types.ts"

/** Carpeta de la biblioteca, dentro de proyectos/: una carpeta por material descargado. */
export const LIBRARY = "biblioteca"
const FICHA = "ficha.json"

const dirs: string[] = []
/** Añade una carpeta de proyectos donde buscar. */
export function addPhotoDir(dir: string): void {
  const d = resolve(dir), i = dirs.indexOf(d)
  if (i >= 0) dirs.splice(i, 1)
  dirs.unshift(d)
}

/** Ruta completa de un archivo de proyectos/, o null. Nunca sale de esa carpeta. */
export function locate(ref: string): string | null {
  outside("file", ref)
  return whereIs(ref)
}
stampWith("file", (ref) => { const full = whereIs(ref), st = full && statSync(full); return st ? `${full}|${st.mtimeMs}|${st.size}` : "" })
function whereIs(ref: string): string | null {
  for (const dir of dirs) {
    const full = isAbsolute(ref) ? resolve(ref) : resolve(dir, ref), rel = relative(dir, full)
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue
    if (existsSync(full)) return full
  }
  return null
}
/** Un sitio de proyectos/ donde guardar algo. */
export const placeFor = (ref: string): string => join(dirs[0], ref)
/** Cómo se guarda una ruta en el documento: relativa a proyectos/ y con barras normales. */
export const short = (full: string): string => {
  for (const dir of dirs) {
    const rel = relative(dir, full)
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.split(sep).join("/")
  }
  return full
}

/** Dónde está un modelo: su nombre en la biblioteca o su ruta dentro de proyectos/. */
export function findModel(ref: string, formats: string[]): { file: string; root: string; name: string; source?: string } {
  const folder = /^[\w.-]+$/.test(ref) ? locate(`${LIBRARY}/${ref}`) : null, card = folder && statSync(folder).isDirectory() ? readFicha(folder) : null
  if (card && card.kind !== "model") throw new KultureError("bad_params", `"${ref}" es ${card.kind === "hdri" ? "un cielo" : "una textura"}, no un modelo.`, { path: "file", hint: card.kind === "hdri" ? `Se usa con scene.environment { image: "${ref}" }.` : `Se usa con material.create { photo: "${ref}" }.` })
  const full = card?.file ? locate(card.file) : locate(ref), root = full && dirs.find((d) => !relative(d, full).startsWith("..") && !isAbsolute(relative(d, full)))
  if (full && root && statSync(full).isFile()) return { file: full, root, name: card?.id ?? basename(full).replace(/\.\w+$/, ""), ...(card ? { source: `${card.source}${card.url ? ` (${card.url})` : ""}, licencia ${card.license}` } : {}) }
  const have = libraryItems("model").map((f) => f.id)
  throw new KultureError("not_found", `No hay ningún modelo "${ref}".`, {
    path: "file",
    hint: `${have.length ? `Descargados: ${have.slice(0, 24).join(", ")}.${suggest(ref, have)} ` : ""}Busca con io { action: "library", kind: "model", query: "armchair" } y descarga con io { action: "fetch", id }. Un archivo tuyo va dentro de proyectos/, con su ruta (${formats.join(", ")}).`,
  })
}
/** Cómo nombrar en el documento una imagen de un modelo. La que venía dentro del archivo se guarda en proyectos/importados/. */
export function keepImage(i: { file?: string; bytes?: Uint8Array; ext: string }): string {
  outside()
  if (i.file) return short(i.file)
  const ref = `importados/${createHash("sha256").update(i.bytes!).digest("hex").slice(0, 16)}${i.ext}`, full = join(dirs[0], ref)
  if (!existsSync(full)) {
    mkdirSync(join(dirs[0], "importados"), { recursive: true })
    writeFileSync(full, i.bytes!)
  }
  return ref
}

export type Ficha = { id: string; name: string; kind: string; size?: [number, number]; maps?: PhotoMaps; file?: string; source: string; url?: string; license: string; authors?: string[]; resolution?: string }

/** La ficha de algo descargado (o null). */
export function readFicha(folder: string): Ficha | null {
  outside("file", join(folder, FICHA))
  try {
    const f = JSON.parse(readFileSync(join(folder, FICHA), "utf8"))
    return f && typeof f.id === "string" ? f : null
  } catch {
    return null
  }
}

/** Lo que hay descargado, por nombre. */
export function libraryItems(kind?: string): Ficha[] {
  outside()
  const out = new Map<string, Ficha>()
  for (const dir of dirs) {
    const lib = join(dir, LIBRARY)
    if (!existsSync(lib)) continue
    for (const e of readdirSync(lib, { withFileTypes: true })) {
      if (!e.isDirectory() || out.has(e.name)) continue
      const f = readFicha(join(lib, e.name))
      if (f && (!kind || f.kind === kind)) out.set(e.name, f)
    }
  }
  return [...out.values()]
}

const IMAGE = READABLE
/** Qué mapa es un archivo, por las palabras de su nombre. El orden importa: de lo más concreto a lo más corriente. */
const KINDS: [keyof PhotoMaps | "skip" | "normalDX", RegExp][] = [
  ["skip", /preview|thumb|sphere|render|translucen|specular|\bspec\b/],
  ["normalDX", /nor(mal)?[ _-]?dx|normal[ _-]?directx/],
  ["normal", /nor(mal)?[ _-]?gl|normal|\bnrm\b|\bnor\b/],
  ["arm", /\barm\b|\borm\b|\brma\b/],
  ["ao", /ambient ?occlusion|\bao\b|occlusion/],
  ["roughness", /rough(ness)?|\brgh\b/],
  ["gloss", /gloss(iness)?|smoothness/],
  ["metallic", /metal(lic|ness)?|\bmtl\b/],
  ["height", /disp(lacement)?|height|\bbump\b/],
  ["opacity", /opacity|alpha/],
  ["color", /diff(use)?|albedo|base ?colou?r|colou?r|\bcol\b/],
]
/** Reconoce los mapas de una carpeta por sus nombres (Poly Haven, ambientCG, Quixel y casi cualquiera). */
export function mapsIn(folder: string): PhotoMaps {
  outside("file", folder)
  const files = readdirSync(folder).filter((f) => IMAGE.test(f)).sort()
  // Lo que comparten todos los nombres no dice nada (un material puede llamarse «rough_wood»)
  const words = (f: string) => basename(f, extname(f)).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/)
  const common = files.length > 1 ? words(files[0]).filter((w) => files.every((f) => words(f).includes(w))) : []
  const maps: Record<string, unknown> = {}
  for (const f of files) {
    const text = words(f).filter((w) => !common.includes(w)).join(" "), hit = KINDS.find(([, re]) => re.test(text))
    const kind = hit?.[0] ?? (files.length === 1 ? "color" : "skip")
    if (kind === "skip") continue
    const path = short(join(folder, f))
    if (kind === "normalDX") {
      if (!maps.normal) Object.assign(maps, { normal: path, normalDown: true })
    } else if (kind === "normal") {
      if (!maps.normal || maps.normalDown) maps.normal = path
      delete maps.normalDown
    } else maps[kind] ??= path
  }
  return maps as PhotoMaps
}

/** `patch`: qué cuadrados de las UV ocupa, si son losetas (tex/udim.ts). */
export type Found = { maps: PhotoMaps; size?: [number, number]; name?: string; patch?: { size: [number, number]; offset: [number, number] } }
/** Unas losetas («piel.<UDIM>.png»), juntas en una imagen de proyectos/importados. */
export function sewnTiles(ref: string, path: string, as: "color" | "data"): { ref: string; size: [number, number]; offset: [number, number] } {
  outside()
  const base = dirs.flatMap((d) => { const at = resolve(d, dirname(ref)), rel = relative(d, at); return rel.startsWith("..") || isAbsolute(rel) ? [] : [at] }).find((at) => tilesAt(join(at, basename(ref))).length)
  if (!base) throw new KultureError("not_found", `No hay ninguna loseta de "${ref}".`, { path, hint: "<UDIM> está en el sitio de los números: piel.<UDIM>.png son piel.1001.png, piel.1002.png…" })
  const { name, ...patch } = sewnFile(join(base, basename(ref)), join(dirs[0], "importados"), as)
  return { ref: `importados/${name}`, ...patch }
}

/** Busca una foto por nombre de la biblioteca, por archivo o por carpeta de mapas. */
export function findPhoto(ref: string, path = "photo"): Found {
  if (UDIM.test(ref)) { const { ref: file, ...patch } = sewnTiles(ref, path, "color"); return { maps: { color: file }, patch } }
  const inLibrary = /^[\w.-]+$/.test(ref) ? locate(`${LIBRARY}/${ref}`) : null
  const full = inLibrary ?? locate(ref)
  if (full && statSync(full).isDirectory()) {
    const card = readFicha(full), maps = card?.maps ?? mapsIn(full)
    if (card && card.kind !== "texture") throw new KultureError("bad_params", `"${ref}" es ${card.kind === "hdri" ? "una foto de entorno" : "un modelo"}, no una textura.`, { path, ...(card.kind === "hdri" ? { hint: `Se usa con scene.environment { image: "${card.file}" }.` } : {}) })
    if (!Object.keys(maps).length) throw new KultureError("not_found", `En la carpeta "${ref}" no hay ninguna imagen que se pueda usar.`, { path, hint: "Se reconocen por el nombre: color, normal, roughness, metal, height, ao, opacity (" + FORMATS + ")." })
    return { maps, ...(card?.size ? { size: card.size } : {}), name: card?.id ?? basename(full) }
  }
  if (full) {
    if (!IMAGE.test(full)) throw new KultureError("bad_params", `"${ref}" no es una imagen que se pueda leer.`, { path, hint: `Se admiten ${FORMATS}.` })
    return { maps: { color: short(full) } }
  }
  const have = libraryItems("texture").map((f) => f.id)
  throw new KultureError("not_found", `No hay ninguna foto "${ref}".`, {
    path,
    hint: `${have.length ? `Descargadas: ${have.slice(0, 24).join(", ")}.${suggest(ref, have)} ` : ""}Busca más con io { action: "library", query: "oak floor" } y descárgalas con io { action: "fetch", id }. Una foto tuya va dentro de proyectos/, con su ruta.`,
    example: { op: "material.create", name: "pared", photo: { color: "fotos/pared.jpg", size: 2 } },
  })
}

/** Comprueba que un archivo de mapa existe y devuelve su ruta corta. */
export function mapFile(ref: string, path: string): string {
  const full = locate(ref)
  if (!full || !statSync(full).isFile()) throw new KultureError("not_found", `No existe la imagen "${ref}".`, { path, hint: "Las imágenes van dentro de proyectos/, con su ruta desde ahí: \"fotos/pared.jpg\"." })
  if (!IMAGE.test(full)) throw new KultureError("bad_params", `"${ref}" no es una imagen que se pueda leer.`, { path, hint: `Se admiten ${FORMATS}.` })
  return short(full)
}

/** Una imagen suelta de proyectos/: cómo se guarda en el documento, y una huella que cambia si cambia el archivo. */
export function imageFile(ref: string, path: string): { ref: string; stamp: string; bytes: () => Buffer } {
  const short = mapFile(ref, path), full = locate(ref)!, st = statSync(full)
  return { ref: short, stamp: `${full}|${Math.round(st.mtimeMs)}|${st.size}`, bytes: () => readFileSync(full) }
}

const FILES = ["color", "opacity", "roughness", "gloss", "metallic", "height", "normal", "ao", "arm"] as const

const stamps = new Map<string, { at: number; text: string }>()
/** Fecha y tamaño de los archivos: cambia si alguien cambia la imagen. Se consulta como mucho una vez por segundo. */
export function photoStamp(m: PhotoMaps): string {
  for (const k of FILES) if (m[k]) outside("file", m[k])
  const key = photoKey(m), hit = stamps.get(key), now = Date.now()
  if (hit && now - hit.at < 1000) return hit.text
  const text = FILES.map((k) => {
    const full = m[k] ? locate(m[k]!) : null
    if (!full) return m[k] ? "?" : ""
    const st = statSync(full)
    return `${Math.round(st.mtimeMs)}.${st.size}`
  }).join("|")
  stamps.set(key, { at: now, text })
  return text
}

/** Lado mayor con el que se guarda una foto, en puntos. */
const MAX_SIDE = 2048
const LIMIT = 1.2e9
/** Fotogramas de un mismo vídeo que se recuerdan: el que se ve y los de al lado. */
const REEL = 4
/** `n`: qué número hizo al llegar. `reel`: de qué vídeo es. */
const cache = new Map<string, { stamp: string; data: PhotoData; n: number; reel?: string }>()
let arrived = 0
/** Una foto ya leída, para otro hilo: sus puntos están en memoria compartida. */
export type ReadyPhoto = { key: string; stamp: string; data: PhotoData; reel?: string }
/** Cuántas han llegado a este hilo, leídas o de otro. */
export const photosHere = (): number => arrived
/** Las que llegaron después de la número `n`. */
export const photosAfter = (n: number): ReadyPhoto[] => [...cache].filter(([, e]) => e.n > n).map(([key, { stamp, data, reel }]) => ({ key, stamp, data, ...(reel === undefined ? {} : { reel }) }))
export function adoptPhotos(list: ReadyPhoto[]): void {
  for (const { key, stamp, data, reel } of list) if (cache.get(key)?.stamp !== stamp) keepPhoto(key, stamp, data, reel)
}
function keepPhoto(key: string, stamp: string, data: PhotoData, reel?: string): void {
  cache.delete(key)
  cache.set(key, { stamp, data, n: ++arrived, ...(reel === undefined ? {} : { reel }) })
  if (reel !== undefined) for (const [k] of [...cache].filter(([, e]) => e.reel === reel).slice(0, -REEL)) cache.delete(k)
  let bytes = 0
  for (const e of cache.values()) bytes += e.data.words.byteLength
  for (const [k, e] of cache) {
    if (bytes <= LIMIT || k === key) break
    cache.delete(k)
    bytes -= e.data.words.byteLength
  }
}

/**
 * Prepara a la vez, entre los hilos, las que aún no se han leído de una lista de juegos de mapas: quien las pida después con `loadPhoto` ya las tiene. No falla
 * nunca: la que no se pueda leer lo dirá cuando se pida.
 */
export function loadPhotos(list: readonly PhotoMaps[]): void {
  const jobs: { key: string; stamp: string; job: Job }[] = [], files: Uint8Array[] = [], where = new Map<string, number>(), seen = new Set<string>()
  let bytes = 0
  for (const m of list) {
    const key = photoKey(m), stamp = photoStamp(m)
    if (cache.get(key)?.stamp === stamp || seen.has(key)) continue
    seen.add(key)
    const from: Record<string, number> = {}, open = (ref: string): number | null => {
      const full = locate(ref), known = full && where.get(full)
      if (!full || typeof known === "number") return known ?? null
      const { size } = statSync(full), b = new Uint8Array(new SharedArrayBuffer(size)), fd = openSync(full, "r")
      try { for (let at = 0; at < size; ) { const n = readSync(fd, b, at, size - at, at); if (!n) return null; at += n } } finally { closeSync(fd) }
      where.set(full, files.length)
      return files.push(b) - 1
    }
    let whole = true
    try {
      for (const [role, ref] of [["color", m.color], ["opacity", m.opacity], ["metallic", m.metallic], ["height", m.height], ["normal", m.normal], ["ao", m.ao], ["arm", m.arm], ["roughness", m.roughness ?? m.gloss]] as const) if (ref) { const n = open(ref); if (n === null) whole = false; else from[role] = n }
    } catch {
      whole = false
    }
    if (whole && Object.keys(from).length) jobs.push({ key, stamp, job: { from, flags: { gloss: !m.roughness && !!m.gloss, normalDown: !!m.normalDown, bump: !!m.bump, solid: !!m.solid } } })
  }
  if (jobs.length < 2) return
  // Por tandas: lo que no quepa en lo que se recuerda habría que leerlo otra vez
  for (let at = 0; at < jobs.length && bytes < LIMIT / 2; at += 24) {
    const some = jobs.slice(at, at + 24), batch = batchOf(some.map((j) => j.job), files, MAX_SIDE)
    share("packMany", packMany, batch, some.length, 1)
    some.forEach(({ key, stamp }, i) => { const data = packed(batch, i, `${key}@${stamp}`); if (data) (keepPhoto(key, stamp, data), (bytes += data.words.byteLength)) })
  }
}

/** Las de unos materiales, todas a la vez. De los vídeos no: cada fotograma se pide cuando toca. */
export function photosAhead(slots: Parameters<typeof photosOf>[0]): void {
  const list = photosOf(slots).filter((p) => !p.video && !cache.has(photoKey(p.maps))).map((p) => p.maps)
  if (list.length > 1) loadPhotos(list)
}

/** Los píxeles de un juego de mapas, listos para mirar. Lanza si falta alguno o no se puede leer. `reel`: de qué vídeo es, si es un fotograma. */
export function loadPhoto(m: PhotoMaps, reel?: string): PhotoData {
  for (const k of FILES) if (m[k]) outside("file", m[k])
  const key = photoKey(m), stamp = photoStamp(m), hit = cache.get(key)
  if (hit && hit.stamp === stamp) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.data
  }
  const read = (ref: string | undefined, as: "color" | "data" = "data") => {
    if (!ref) return undefined
    const full = locate(ref)
    if (!full) throw new KultureError("not_found", `falta la imagen "${ref}"`)
    return readImage(readFileSync(full), ref, as)
  }
  const input: PackInput = {
    color: read(m.color, "color"), opacity: read(m.opacity), metallic: read(m.metallic), height: read(m.height), normal: read(m.normal), ao: read(m.ao), arm: read(m.arm),
    roughness: read(m.roughness ?? m.gloss), gloss: !m.roughness && !!m.gloss, normalDown: !!m.normalDown, bump: !!m.bump, solid: !!m.solid,
  }
  // El mismo archivo para rugosidad y metal (así vienen en los glTF) se lee una vez
  if (m.metallic && m.metallic === m.roughness) input.metallic = input.roughness
  const data = packPhoto(`${key}@${stamp}`, input, MAX_SIDE)
  keepPhoto(key, stamp, data, reel)
  return data
}
