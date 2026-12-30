// De dónde salen las imágenes del laboratorio (un archivo, o la foto que se acaba de hacer, con su luz entera, sus distancias y sus objetos) y cómo se guardan.

import { readFileSync } from "node:fs"
import { extname } from "node:path"
import { KultureError, suggest } from "../core/errors.ts"
import { readEXR, isEXR } from "../io/exr.ts"
import { READABLE, readImage } from "../io/image.ts"
import { readLight } from "../io/light.ts"
import { type Spec, isClear, isDeep, isLight, savePicture } from "../io/save.ts"
import { glow } from "../render/post.ts"
import { makeToner, untone } from "../render/tone.ts"
import type { Shot } from "../render/types.ts"
import { scratch } from "../side/pool.ts"
import { type Table, readCube } from "./cube.ts"
import { type Plate, clamp01, toLight, toScreen } from "./image.ts"

/** Una imagen de un archivo: con toda su luz si la trae (EXR, HDR), o como se ve. */
export function openPlate(file: string, name: string): Plate {
  const bytes = readFileSync(file)
  if (isEXR(bytes)) {
    const x = readEXR(bytes, name, (n) => /(^|\.)([RGBA]|Z|Depth\.Z|V)$/i.test(n)), n = x.width * x.height, names = x.channels.map((c) => c.name)
    // La imagen entera de un EXR con partes es la «Combined»; si no, la que no tenga apellido
    const base = ["", "ViewLayer.Combined.", ...names.filter((q) => /\.Combined\.R$/.test(q)).map((q) => q.slice(0, -1)), ...names.filter((q) => /(^|\.)R$/.test(q)).map((q) => q.slice(0, -1))].find((p) => names.includes(`${p}R`) && names.includes(`${p}G`)), at = (q: string): ArrayLike<number> | null => x.channels.find((c) => c.name === q)?.data ?? null
    const R = base === undefined ? at(names[0]) : at(`${base}R`), G = base === undefined ? R : at(`${base}G`), B = base === undefined ? R : at(`${base}B`), A = base === undefined ? null : at(`${base}A`), z = x.channels.find((c) => /(^|\.)(Z|Depth\.Z)$/i.test(c.name))?.data, d = new Float32Array(n * 4)
    if (!R || !G || !B) throw new KultureError("bad_file", `"${name}" no lleva ninguna imagen de color.`, { hint: `Lleva: ${names.slice(0, 12).join(", ")}.` })
    for (let i = 0; i < n; i++) { d[i * 4] = fine(R[i]); d[i * 4 + 1] = fine(G[i]); d[i * 4 + 2] = fine(B[i]); d[i * 4 + 3] = A ? clamp01(A[i]) : 1 }
    return { w: x.width, h: x.height, d, screen: false, depth: z ? Float32Array.from(z as Float32Array, (v) => (v > 0 && v < 1e9 ? v : Infinity)) : null }
  }
  if (/^#\?R/.test(String.fromCharCode(...bytes.subarray(0, 3)))) {
    const l = readLight(bytes, name), n = l.width * l.height, d = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) { for (let c = 0; c < 3; c++) d[i * 4 + c] = fine(l.rgb[i * 3 + c]); d[i * 4 + 3] = 1 }
    return { w: l.width, h: l.height, d, screen: false }
  }
  const p = readImage(bytes, name), n = p.width * p.height, d = new Float32Array(n * 4), k = p.bits === 16 ? 1 / 65535 : 1 / 255, gray = p.channels < 3, clear = p.channels === 2 || p.channels === 4
  for (let i = 0, q = 0; i < n; i++, q += p.channels) {
    const a = clear ? p.data[q + p.channels - 1] * k : 1
    d[i * 4] = p.data[q] * k * a; d[i * 4 + 1] = p.data[q + (gray ? 0 : 1)] * k * a; d[i * 4 + 2] = p.data[q + (gray ? 0 : 2)] * k * a; d[i * 4 + 3] = a
  }
  return { w: p.width, h: p.height, d, screen: true }
}
const fine = (v: number): number => (v > -1e9 && v < 1e9 ? v : 0)
export const openTable = (file: string, name: string): Table => { if (extname(file).toLowerCase() !== ".cube") throw new KultureError("bad_params", `"${name}" no es una tabla .cube.`, { hint: "Guárdala en .cube desde el programa del que sale." }); return readCube(readFileSync(file, "utf8"), name) }
export const isPicture = (file: string): boolean => READABLE.test(file)

/** La foto que se acaba de hacer. `bloom` y `vignette`, los de la escena: van ya puestos, como en la foto. */
export function shotPlate(s: Shot, seen: boolean): Plate {
  const { width: w, height: h, film } = s, { bloom = 0, vignette = 0, background } = s.look, n = w * h, d = Float32Array.from(s.light), depth = new Float32Array(n)
  // Un fondo de color (o una foto) tiene que salir como se pidió: se pone la luz que, con la curva, da justo ese color
  const rest = seen && !s.hasAlpha && background !== "environment" ? behindSeen(d, s) : null
  for (let i = 0; i < n; i++) { const a = film.alpha[i]; depth[i] = a > 0.02 * s.samples && film.depth[i] > 0 ? film.depth[i] / a : Infinity }
  const b = s.hasAlpha ? 0 : Math.min(1, Math.max(0, bloom)) * 0.3, v = s.hasAlpha ? 0 : Math.min(1, Math.max(0, vignette))
  if (b > 0) { const three = new Float32Array(n * 3); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) three[i * 3 + c] = d[i * 4 + c]; const halo = scratch(() => glow(three, w, h)); for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) d[i * 4 + c] = d[i * 4 + c] * (1 - b) + halo[i * 3 + c] * b }
  if (v > 0) for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { const dx = x + 0.5 - w / 2, dy = y + 0.5 - h / 2, r2 = (dx * dx + dy * dy) / ((w * w + h * h) / 4), k = 1 - v * r2 * (0.4 + 0.6 * r2); for (let c = 0; c < 3; c++) d[i * 4 + c] *= k }
  return { w, h, d, screen: false, depth, rest }
}
/** Cambia el color del fondo por la luz que daría ese color en pantalla. Con la mitad de tapado, la mitad. */
function behindSeen(d: Float32Array, { behind, look, film, samples }: Shot): Float32Array | null {
  const tone = makeToner(look.tone ?? "agx", 1, { contrast: look.contrast ?? 1, saturation: look.saturation ?? 1, warmth: look.warmth ?? 0, tint: look.tint ?? 0, faded: look.faded ?? 0, lift: look.lift ?? 0, vivid: look.vivid ?? 0 }, true)
  const want = [0, 0, 0], got = new Float64Array(3), known = new Map<number, readonly number[]>()
  let rest: Float32Array | null = null
  /** El blanco no se alcanza nunca con una curva: de ahí a él, luz de sobra. */
  const back = (): readonly number[] => untone(tone, want).map((v, c) => (want[c] > 0.97 ? v + ((want[c] - 0.97) / 0.03) * Math.max(0, 12 - v) : want[c] < 5e-4 ? v * (want[c] / 5e-4) : v))
  for (let i = 0, k = 0; k < behind.length; i++, k += 3) {
    const miss = 1 - Math.min(1, film.alpha[i] / samples)
    if (!(miss > 1e-3) || !(behind[k] + behind[k + 1] + behind[k + 2] > 0)) continue
    // Una foto tiene muchos colores: a 1024 pasos por canal, y cada uno se busca una vez
    let key = 0
    for (let c = 0; c < 3; c++) { want[c] = clamp01(behind[k + c] / miss); key = key * 1024 + Math.round(Math.sqrt(want[c]) * 1023) }
    let to = known.get(key)
    if (!to) { for (let c = 0; c < 3; c++) want[c] = (Math.round(Math.sqrt(want[c]) * 1023) / 1023) ** 2; to = back(); tone(to[0], to[1], to[2], got); known.set(key, (to = [...to, want[0] - got[0], want[1] - got[1], want[2] - got[2]])) }
    for (let c = 0; c < 3; c++) d[i * 4 + c] += to[c] * miss - behind[k + c]
    if (Math.abs(to[3]) + Math.abs(to[4]) + Math.abs(to[5]) > 0.004) { rest ??= new Float32Array(d.length); for (let c = 0; c < 3; c++) rest[i * 4 + c] = to[3 + c] * miss }
  }
  return rest
}
/** Qué parte de cada punto es de unos objetos, y a qué distancia están. De cada punto se sabe lo que ve su centro: el borde se suaviza un punto. */
export function objectsOf(s: Shot, name: (id: string, path: string) => readonly string[]): { mask: (ids: readonly string[], path: string) => Float32Array; distance: (ids: readonly string[], path: string) => { at: number; half: number } } {
  const { film, scene, samples, width: w, height: h } = s, n = w * h, seen = [...new Set(film.objId)].filter((k) => k > 0 && k <= scene.objects.length).map((k) => scene.objects[k - 1].id)
  const which = (ids: readonly string[], path: string): Set<number> => {
    const all = new Set(ids.flatMap((id) => name(id, path))), out = new Set<number>()
    scene.objects.forEach((o, k) => { if (all.has(o.id)) out.add(k + 1) })
    if (![...out].some((k) => seen.includes(scene.objects[k - 1].id))) throw new KultureError("not_found", `${ids.map((i) => `"${i}"`).join(", ")} no sale en esta foto.`, { path, hint: `Se ven: ${seen.slice(0, 20).join(", ")}.${suggest(ids[0], seen)}` })
    return out
  }
  return {
    mask(ids, path) {
      const own = which(ids, path), one = new Float32Array(n), out = new Float32Array(n)
      for (let i = 0; i < n; i++) one[i] = own.has(film.objId[i]) ? 1 : 0
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
        const l = one[x ? i - 1 : i], r = one[x < w - 1 ? i + 1 : i], u = one[y ? i - w : i], d = one[y < h - 1 ? i + w : i], v = one[i]
        out[i] = l === v && r === v && u === v && d === v ? v : v * 0.5 + (l + r + u + d) * 0.125
      }
      return out
    },
    distance(ids, path) {
      const own = which(ids, path), z: number[] = []
      for (let i = 0, step = Math.max(1, Math.floor(n / 400_000)); i < n; i += step) if (own.has(film.objId[i]) && film.alpha[i] > 0.5 * samples) z.push(film.depth[i] / film.alpha[i])
      z.sort((a, b) => a - b)
      const near = z[Math.floor(z.length * 0.05)] ?? 1, far = z[Math.floor(z.length * 0.95)] ?? near
      return { at: (near + far) / 2, half: (far - near) / 2 }
    },
  }
}

/** Guarda una imagen del laboratorio en lo que diga su terminación. Devuelve también los puntos de 8 bits, para enseñarla. */
export async function savePlate(file: string, spec: Spec, p: Plate): Promise<{ rgba: Uint8Array; clear: boolean; bytes: number }> {
  const n = p.w * p.h, { d } = p, rgba = new Uint8Array(n * 4)
  let clear = false
  for (let i = 0; i < n * 4; i += 4) if (d[i + 3] < 0.999) { clear = true; break }
  const light = isLight(spec), deep = isDeep(spec), sixteen = deep ? new Uint16Array(n * 4) : null, whole = light ? new Float32Array(n * 4) : null
  for (let i = 0; i < n * 4; i += 4) {
    const a = clear ? clamp01(d[i + 3]) : 1, q = a > 1e-5 && a < 1 ? 1 / a : 1
    for (let c = 0; c < 3; c++) {
      const v = d[i + c] * q, seen = p.screen ? v : toScreen(v)
      // Media unidad al azar pero fija, para que un degradado no haga bandas
      rgba[i + c] = Math.max(0, Math.min(255, seen * 255 + 0.5 + (((Math.imul(i + c * 7 + 1, 0x9e3779b1) >>> 16) & 255) / 255 - 0.5) * 0.7)) | 0
      if (sixteen) sixteen[i + c] = Math.round(clamp01(seen) * 65535)
      // En un EXR va luz: lo que ya lleva la curva se guarda como se ve, sin la gamma
      if (whole) whole[i + c] = p.screen ? toLight(v) * a : d[i + c]
    }
    rgba[i + 3] = Math.round(a * 255)
    if (sixteen) sixteen[i + 3] = Math.round(a * 65535)
    if (whole) whole[i + 3] = a
  }
  if (clear && !isClear(spec)) throw new KultureError("bad_params", `La imagen tiene partes transparentes y un .${spec.kind} no las guarda.`, { path: "file", hint: "Guárdala en .png, .tif o .exr, o pon algo detrás con { fill: '#ffffff' }." })
  const bytes = await savePicture(file, spec, { width: p.w, height: p.h, alpha: clear }, { ...(whole ? { light: whole } : sixteen ? { sixteen } : { eight: rgba }) })
  return { rgba, clear, bytes }
}
