// La biblioteca: fotos de materiales, cielos y modelos de Poly Haven (polyhaven.com, todo CC0). Buscar enseña una hoja
// de miniaturas con sus medidas reales; descargar deja los archivos en proyectos/biblioteca/<id>/ con su ficha.
// Es lo único de Kulture que sale a la red, y solo cuando alguien lo pide. Lo que llega de fuera no es de fiar: solo
// se habla con las direcciones de abajo, se comprueban tamaño y huella, y ningún nombre de archivo sale de su carpeta.

import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { KultureError, suggest } from "../core/errors.ts"
import { Canvas } from "../look/png.ts"
import { LIBRARY, type Ficha, readFicha } from "../tex/photos.ts"
import type { PhotoMaps } from "../tex/types.ts"
import { readImage } from "./image.ts"

const HOSTS = ["api.polyhaven.com", "dl.polyhaven.org", "cdn.polyhaven.com"]
/** Cómo se presenta: Poly Haven pide el nombre del programa. Solo el nombre; nada de quien lo usa ni de su equipo. */
const AGENT = process.env.KULTURE_USER_AGENT || "Kulture"
const MAX_FILE = 120e6, MAX_TOTAL = 400e6, WEEK = 7 * 864e5

export const KINDS = { texture: "textures", hdri: "hdris", model: "models" } as const
export type Kind = keyof typeof KINDS
export const RESOLUTIONS = ["1k", "2k", "4k", "8k"]

async function get(url: string, seconds: number, limit: number): Promise<Buffer> {
  const u = new URL(url)
  if (u.protocol !== "https:" || !HOSTS.includes(u.hostname)) throw new KultureError("bad_path", `La biblioteca no descarga de "${u.hostname}".`)
  let r: Response
  try {
    r = await fetch(u, { headers: { "User-Agent": AGENT }, redirect: "error", signal: AbortSignal.timeout(seconds * 1000) })
  } catch (e) {
    throw new KultureError("network", `No se pudo llegar a ${u.hostname}: ${(e as Error).name === "TimeoutError" ? "tardó demasiado" : "sin conexión"}.`, { hint: "Lo ya descargado sigue sirviendo. Sin red: los materiales hechos (help { topic: 'presets' }) o una foto tuya dentro de proyectos/." })
  }
  if (!r.ok) throw new KultureError(r.status === 404 ? "not_found" : "network", `${u.hostname} respondió ${r.status}.`)
  const parts: Uint8Array[] = []
  let n = 0
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
    if ((n += p.length) > limit) throw new KultureError("network", `${u.pathname.split("/").pop()} pesa más de lo que decía: descarga cancelada.`)
    parts.push(p)
  }
  return Buffer.concat(parts)
}

type Item = { name: string; tags: string[]; categories: string[]; description: string; size?: [number, number]; popular: number; thumb: string }
const WORD = /[^\p{L}\p{N} .,'()+-]/gu
const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(WORD, " ").slice(0, max) : "")
const list = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 40).map((x) => clean(x, 40).trim()) : [])
const metres = (mm: number): number => Math.round(mm) / 1000

const indexes = new Map<Kind, { at: number; items: Map<string, Item> }>()
/** El catálogo de un tipo, guardado una semana. Sin red vale el que hubiera. */
async function catalogue(root: string, kind: Kind): Promise<Map<string, Item>> {
  const hit = indexes.get(kind)
  if (hit && Date.now() - hit.at < WEEK) return hit.items
  const file = join(root, LIBRARY, `.catalogo-${kind}.json`)
  let raw: Record<string, any> | null = null, at = 0
  const old = existsSync(file) ? file : null
  if (old && Date.now() - statSync(old).mtimeMs < WEEK) {
    raw = JSON.parse(readFileSync(old, "utf8"))
    at = statSync(old).mtimeMs
  } else {
    try {
      raw = JSON.parse((await get(`https://api.polyhaven.com/assets?type=${KINDS[kind]}`, 30, 20e6)).toString("utf8"))
      at = Date.now()
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(raw))
    } catch (e) {
      if (!old) throw e
      raw = JSON.parse(readFileSync(old, "utf8"))
      at = Date.now() - WEEK + 36e5
    }
  }
  const items = new Map<string, Item>()
  for (const [id, a] of Object.entries(raw!)) {
    if (!/^[\w-]{1,80}$/.test(id) || !a || typeof a !== "object") continue
    const d = a.dimensions, flat = Array.isArray(d) && d.length >= 2 && d.every((n: unknown) => typeof n === "number" && n > 0)
    items.set(id, { name: clean(a.name, 60) || id, tags: list(a.tags), categories: list(a.categories), description: clean(a.description, 300), ...(flat && kind === "texture" ? { size: [metres(d[0]), metres(d[1])] as [number, number] } : {}), popular: Number(a.download_count) || 0, thumb: typeof a.thumbnail_url === "string" ? a.thumbnail_url : "" })
  }
  indexes.set(kind, { at, items })
  return items
}

/** Lo que más se pide en español, dicho como lo nombra el catálogo. */
const ENGLISH: Record<string, string> = {
  madera: "wood", roble: "oak", nogal: "walnut", pino: "pine", corteza: "bark", tabla: "planks", tablas: "planks", tarima: "parquet", suelo: "floor", pared: "wall", muro: "wall", ladrillo: "brick", ladrillos: "brick", piedra: "stone", roca: "rock", rocas: "rock",
  grava: "gravel", arena: "sand", tierra: "ground", barro: "mud", hierba: "grass", cesped: "grass", hojas: "leaves", musgo: "moss", nieve: "snow", hielo: "ice", hormigon: "concrete", cemento: "concrete", yeso: "plaster", estuco: "plaster", pintura: "painted", pintado: "painted",
  metal: "metal", oxido: "rust", oxidado: "rusty", chapa: "metal", acero: "steel", cobre: "copper", tela: "fabric", lana: "wool", algodon: "cotton", vaquero: "denim", cuero: "leather", piel: "leather", terciopelo: "velvet", alfombra: "carpet", lino: "linen", azulejo: "tiles", azulejos: "tiles", baldosa: "tiles", baldosas: "tiles",
  marmol: "marble", asfalto: "asphalt", carretera: "road", tejado: "roof", tejas: "roof", papel: "paper", carton: "cardboard", bosque: "forest", playa: "beach", cielo: "sky", nublado: "overcast", atardecer: "sunset", amanecer: "sunrise", noche: "night", estudio: "studio", interior: "indoor", exterior: "outdoor", calle: "street", ciudad: "urban",
  silla: "chair", sillon: "armchair", mesa: "table", lampara: "lamp", planta: "plant", arbol: "tree", jarron: "vase", libro: "book", libros: "book", comida: "food", fruta: "fruit", viejo: "old", vieja: "old", sucio: "dirty", limpio: "clean", oscuro: "dark", claro: "light", blanco: "white", negro: "black", rojo: "red", verde: "green", azul: "blue", gris: "grey", marron: "brown",
}
const words = (s: string): string[] => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** Busca por palabras en nombres, etiquetas, familias y descripciones. */
export async function searchLibrary(root: string, req: Record<string, any>): Promise<Record<string, unknown> & { png?: Buffer }> {
  const kind = kindOf(req.kind), all = await catalogue(root, kind)
  const asked = words(String(req.query ?? "")).map((w) => ENGLISH[w] ?? w).filter((w) => !["de", "del", "la", "el", "con", "para", "un", "una", "of", "the", "a", "with", "and", "y"].includes(w))
  const scored: { id: string; item: Item; score: number; hits: number }[] = []
  for (const [id, item] of all) {
    const fields: [string[], number][] = [[words(`${id} ${item.name}`), 6], [item.tags.flatMap(words), 4], [item.categories.flatMap(words), 4], [words(item.description), 1]]
    let score = 0, hits = 0
    for (const w of asked) {
      let best = 0
      for (const [text, value] of fields) for (const t of text) {
        const v = t === w ? value : t.startsWith(w) || (t.length > 3 && w.startsWith(t)) ? value * 0.7 : 0
        if (v > best) best = v
      }
      if (best) hits++
      score += best
    }
    if (!asked.length || hits) scored.push({ id, item, score: score + Math.log10(1 + item.popular) * 0.25, hits })
  }
  // Primero lo que casa con más palabras de las pedidas
  scored.sort((a, b) => b.hits - a.hits || b.score - a.score)
  if (!scored.length) throw new KultureError("not_found", `Nada en la biblioteca casa con "${req.query}".`, { path: "query", hint: "Busca con palabras sueltas y en inglés (oak floor, red brick, rough plaster). Familias de texturas: wood, brick, rock, concrete, plaster, metal, fabric, leather, terrain, sand, road, roofing, tiles, bark, snow.", example: { action: "library", query: "oak planks" } })
  const limit = Math.max(1, Math.min(24, Math.round(Number(req.limit) || 12))), top = scored.slice(0, limit)
  const results = top.map(({ id, item }) => ({ id, name: item.name, ...(item.size ? { size: item.size } : {}), tags: item.tags.slice(0, 6), ...(readFicha(join(root, LIBRARY, id)) ? { downloaded: true } : {}) }))
  const png = req.preview === false ? undefined : await sheet(top)
  return {
    ok: true, kind, found: scored.length, results,
    source: "Poly Haven (polyhaven.com), licencia CC0",
    next: kind === "texture" ? "io { action: 'fetch', id } la descarga; después, material.create { photo: id }." : kind === "hdri" ? "io { action: 'fetch', id, kind: 'hdri' } la descarga; después, scene.environment { image: id }." : "io { action: 'fetch', id, kind: 'model' } lo descarga; después, object.import { file: id }.",
    ...(png ? { png } : {}),
  }
}

function kindOf(v: unknown): Kind {
  if (v === undefined) return "texture"
  const k = String(v).toLowerCase().replace(/s$/, "") as Kind, alias: Record<string, Kind> = { photo: "texture", foto: "texture", material: "texture", sky: "hdri", environment: "hdri", cielo: "hdri", modelo: "model", object: "model" }
  const kind = k in KINDS ? k : alias[k]
  if (!kind) throw new KultureError("bad_params", `Tipo desconocido: "${v}".`, { path: "kind", hint: `Tipos: ${Object.keys(KINDS).join(", ")}.${suggest(String(v), Object.keys(KINDS))}` })
  return kind
}

/** Hoja con las miniaturas, su id y su medida. Las que no lleguen se quedan en gris. */
async function sheet(top: { id: string; item: Item }[]): Promise<Buffer | undefined> {
  const cell = 200, gap = 8, foot = 42, cols = Math.min(4, top.length), rows = Math.ceil(top.length / cols)
  const pics = await Promise.all(top.map(async ({ item }) => {
    try {
      const u = new URL(item.thumb)
      u.search = "?width=200&height=200&format=jpg"
      return readImage(await get(u.href, 15, 2e6), "miniatura")
    } catch {
      return null
    }
  }))
  if (pics.every((p) => !p)) return undefined
  const c = new Canvas(cols * (cell + gap) + gap, rows * (cell + foot + gap) + gap, [24, 26, 30])
  top.forEach(({ id, item }, i) => {
    const x0 = gap + (i % cols) * (cell + gap), y0 = gap + Math.floor(i / cols) * (cell + foot + gap), p = pics[i]
    c.rect(x0, y0, cell, cell, [52, 55, 62])
    if (p) {
      const s = Math.min(cell / p.width, cell / p.height, 1), w = Math.round(p.width * s), h = Math.round(p.height * s), ox = x0 + ((cell - w) >> 1), oy = y0 + ((cell - h) >> 1)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = (Math.min(p.height - 1, Math.floor(y / s)) * p.width + Math.min(p.width - 1, Math.floor(x / s))) * p.channels, g = p.channels < 3
        c.blend(ox + x, oy + y, [p.data[o], p.data[o + (g ? 0 : 1)], p.data[o + (g ? 0 : 2)]], 1)
      }
    }
    c.text(id.length > 25 ? `${id.slice(0, 24)}…` : id, x0, y0 + cell + 2)
    if (item.size) c.text(`${item.size.map((v) => Number(v.toFixed(2))).join(" x ")} m`, x0, y0 + cell + 21, [150, 158, 170])
  })
  return c.toPNG()
}

type Remote = { url: string; size: number; md5: string }
const remote = (v: any): Remote | null => (v && typeof v.url === "string" && typeof v.size === "number" && typeof v.md5 === "string" ? { url: v.url, size: v.size, md5: v.md5 } : null)

/** Descarga algo de la biblioteca. Si ya estaba a esa resolución, devuelve su ficha sin tocar la red. */
export async function fetchAsset(root: string, req: Record<string, any>): Promise<Record<string, unknown>> {
  const id = String(req.id ?? req.name ?? "")
  if (!/^[\w-]{1,80}$/.test(id)) throw new KultureError("bad_params", "`fetch` necesita el `id` de algo de la biblioteca.", { path: "id", hint: "Búscalo con io { action: 'library', query: 'oak floor' }.", example: { action: "fetch", id: "oak_wood_planks" } })
  const folder = join(root, LIBRARY, id), have = readFicha(folder)
  const resolution = String(req.resolution ?? have?.resolution ?? "2k").toLowerCase()
  if (!RESOLUTIONS.includes(resolution)) throw new KultureError("bad_params", `Resolución desconocida: "${req.resolution}".`, { path: "resolution", hint: `Resoluciones: ${RESOLUTIONS.join(", ")}. 2k (por defecto) basta casi siempre; 4k para verlo muy de cerca.` })
  if (have && have.resolution === resolution) return answer(have, true)
  if (!have && existsSync(folder)) throw new KultureError("duplicate", `Ya hay una carpeta "${LIBRARY}/${id}" que no es de la biblioteca: no se toca.`, { hint: "Cámbiale el nombre y vuelve a pedirlo." })
  let kind = req.kind === undefined ? undefined : kindOf(req.kind), item: Item | undefined
  for (const k of kind ? [kind] : (Object.keys(KINDS) as Kind[])) {
    item = (await catalogue(root, k)).get(id)
    if (item) {
      kind = k
      break
    }
  }
  if (!item || !kind) {
    const ids = [...(await catalogue(root, kind ?? "texture")).keys()]
    throw new KultureError("not_found", `No hay nada con id "${id}" en la biblioteca.`, { path: "id", hint: `Búscalo con io { action: "library", query: "${words(id).join(" ")}" }.${suggest(id, ids)}` })
  }
  const files = JSON.parse((await get(`https://api.polyhaven.com/files/${id}`, 30, 5e6)).toString("utf8")) as Record<string, any>
  // Qué se descarga: ruta dentro de la carpeta → de dónde
  const want = new Map<string, Remote>(), maps: Record<string, string> = {}
  const at = (group: any, ...formats: string[]): Remote | null => {
    const r = group?.[resolution] ?? group?.[RESOLUTIONS.find((x) => group?.[x]) ?? ""]
    for (const f of formats) if (remote(r?.[f])) return remote(r[f])
    return null
  }
  if (kind === "texture") {
    const keys = Object.keys(files), find = (re: RegExp) => keys.find((k) => re.test(k))
    const add = (map: keyof PhotoMaps, key: string | undefined) => {
      const r = key ? at(files[key], "jpg", "png") : null
      if (!r) return false
      // Sin la resolución en el nombre: al bajarla a otra, los documentos que ya la usan siguen valiendo
      const name = `${id}_${map}.${/\.png$/i.test(r.url) ? "png" : "jpg"}`
      want.set(name, r)
      maps[map] = `${LIBRARY}/${id}/${name}`
      return true
    }
    add("color", find(/^diffuse$/i) ?? find(/^(diff|col|albedo)/i))
    add("normal", find(/^nor_gl$/i))
    if (!add("arm", find(/^arm$/i))) {
      add("roughness", find(/^rough/i))
      add("ao", find(/^ao$/i))
      add("metallic", find(/^metal/i))
    }
    add("height", find(/^disp/i))
    add("opacity", find(/^(opacity|alpha|mask)$/i))
    if (!maps.color) throw new KultureError("unsupported", `"${id}" no trae ningún mapa de color que Kulture sepa leer.`, { path: "id" })
  } else if (kind === "hdri") {
    const r = at(files.hdri, "hdr")
    if (!r) throw new KultureError("unsupported", `"${id}" no tiene archivo .hdr.`, { path: "id" })
    want.set(`${id}.hdr`, r)
  } else {
    const r = files.gltf?.[resolution]?.gltf ?? files.gltf?.[RESOLUTIONS.find((x) => files.gltf?.[x]) ?? ""]?.gltf, main = remote(r)
    if (!main) throw new KultureError("unsupported", `"${id}" no se puede descargar como glTF.`, { path: "id" })
    want.set(`${id}.gltf`, main)
    for (const [path, v] of Object.entries(r.include ?? {})) if (remote(v)) want.set(path, remote(v)!)
    // Sus glTF llevan el color en JPEG, que no guarda transparencia: el recorte de las hojas va en un mapa aparte
    for (const key of Object.keys(files)) if (/(^|_)(alpha|opacity)$/i.test(key)) {
      const a = at(files[key], "png", "jpg")
      if (a) want.set(`textures/${a.url.split("/").pop()}`, a)
    }
  }
  // Rutas dentro de la carpeta y tamaños razonables, antes de pedir nada
  let total = 0
  const temp = join(root, LIBRARY, `.bajando-${id}-${randomBytes(4).toString("hex")}`)
  for (const [path, r] of want) {
    if (!/^[\w./ -]+$/.test(path) || !resolve(temp, path).startsWith(resolve(temp) + sep)) throw new KultureError("bad_path", `La biblioteca devolvió un nombre de archivo no válido: "${path.slice(0, 60)}".`)
    if (r.size > MAX_FILE) throw new KultureError("unsupported", `"${path}" pesa ${Math.round(r.size / 1e6)} MB: demasiado.`, { path: "resolution", hint: "Pide una resolución menor." })
    total += r.size
  }
  if (total > MAX_TOTAL) throw new KultureError("unsupported", `"${id}" a ${resolution} pesa ${Math.round(total / 1e6)} MB.`, { path: "resolution", hint: "Pide una resolución menor." })
  try {
    const queue = [...want], one = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [path, r] = next, bytes = await get(r.url, 180, r.size + 1024)
        if (createHash("md5").update(bytes).digest("hex") !== r.md5) throw new KultureError("network", `"${path}" llegó estropeado.`, { hint: "Vuelve a pedirlo." })
        const full = join(temp, path)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, bytes)
      }
    }
    await Promise.all([one(), one(), one(), one()])
    const ficha: Ficha = {
      id, name: item.name, kind, ...(kind === "texture" ? { size: item.size ?? [2, 2], maps: maps as PhotoMaps } : { file: `${LIBRARY}/${id}/${[...want.keys()][0]}` }),
      source: "Poly Haven", url: `https://polyhaven.com/a/${id}`, license: "CC0", resolution,
    }
    writeFileSync(join(temp, "ficha.json"), JSON.stringify(ficha, null, 1))
    // La carpeta aparece entera o no aparece
    rmSync(folder, { recursive: true, force: true })
    renameSync(temp, folder)
    return { ...answer(ficha, false), megabytes: Number((total / 1e6).toFixed(1)) }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function answer(f: Ficha, before: boolean): Record<string, unknown> {
  const use = f.kind === "texture" ? { op: "material.create", name: f.id.split("_")[0], photo: f.id } : f.kind === "hdri" ? { op: "scene.environment", image: f.id } : { op: "object.import", file: f.id }
  return { ok: true, id: f.id, name: f.name, kind: f.kind, ...(f.size ? { size: f.size } : {}), ...(f.maps ? { maps: Object.keys(f.maps) } : {}), ...(f.file ? { file: f.file } : {}), resolution: f.resolution, ...(before ? { already: true } : {}), source: `${f.source} (${f.url}), licencia ${f.license}`, use }
}
