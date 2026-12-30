// Quién es quién: cada IA se reconoce por su color y por una figura básica, la misma en su tarjeta, en la actividad y en
// la línea de tiempo. La figura hace falta: dos colores parecidos se confunden, un cubo y una pirámide no.

import { bus } from "./dom.js"
import { say } from "./words.js"

/** Las figuras y su nombre, que se dice en voz alta en las etiquetas para lectores de pantalla. */
const NAMES = { cube: "cubo", pyramid: "pirámide", sphere: "esfera", ring: "anillo", cylinder: "cilindro", gem: "gema", capsule: "cápsula", cone: "cono" }
export const shapeName = (shape) => say(NAMES[shape] ?? NAMES.cube)

// Dibujadas con luz desde arriba a la izquierda: `hi` la cara clara, `lo` la oscura
const PARTS = {
  cube: () => '<path class="hi" d="M16 3.5 27.2 9.8 16 16.1 4.8 9.8z"/><path d="M4.8 9.8 16 16.1v12.4L4.8 22.2z"/><path class="lo" d="M27.2 9.8v12.4L16 28.5V16.1z"/>',
  pyramid: () => '<path class="hi" d="M16 3.5 13.4 28.2 3.6 23.6z"/><path class="lo" d="M16 3.5 28.4 23 13.4 28.2z"/>',
  sphere: (id) => `<defs><radialGradient id="${id}" cx=".36" cy=".3" r=".78"><stop class="hi" offset="0"/><stop class="md" offset=".48"/><stop class="lo" offset="1"/></radialGradient></defs><circle cx="16" cy="16" r="12.2" style="fill:url(#${id})"/>`,
  ring: () => '<path class="lo" fill-rule="evenodd" d="M16 8.5c7.4 0 13 3.8 13 8.7S23.4 26 16 26 3 22.1 3 17.2s5.6-8.7 13-8.7zm0 5.7c-3.6 0-6 1.3-6 3s2.4 3 6 3 6-1.3 6-3-2.4-3-6-3z"/><path fill-rule="evenodd" d="M16 6.5c7.4 0 13 3.7 13 8.5s-5.6 8.5-13 8.5S3 19.8 3 15s5.6-8.5 13-8.5zm0 5.4c-3.6 0-6 1.3-6 3.1s2.4 3.1 6 3.1 6-1.3 6-3.1-2.4-3.1-6-3.1z"/><path class="hi" d="M5 13.8C6.2 10 10.6 7.7 16 7.7c2.6 0 5 .5 7 1.5-2-.4-4.2-.6-6.5-.5-5.3.2-9.6 2.1-11.5 5.1z"/>',
  cylinder: () => '<path d="M5.5 8.5v15c0 2.8 4.7 5 10.5 5v-15z"/><path class="lo" d="M26.5 8.5v15c0 2.8-4.7 5-10.5 5v-15z"/><ellipse class="hi" cx="16" cy="8.5" rx="10.5" ry="4.9"/>',
  gem: () => '<path class="hi" d="M16 2.8 14.2 18 4.2 14.8z"/><path d="M16 2.8 27.8 14.8 14.2 18z"/><path d="M4.2 14.8 14.2 18 16 29.2z" style="opacity:.86"/><path class="lo" d="M27.8 14.8 16 29.2 14.2 18z"/>',
  capsule: () => '<g transform="rotate(38 16 16)"><rect x="9" y="3" width="14" height="26" rx="7"/><path class="lo" d="M16 3a7 7 0 0 1 7 7v12a7 7 0 0 1-7 7c3-1.5 4-4 4-7V10c0-3-1-5.5-4-7z"/><path class="hi" d="M13 6.2c1.2 0 1.7 1 1.7 2.2v9c0 1.2-.5 2-1.7 2s-1.7-.8-1.7-2v-9c0-1.2.5-2.2 1.7-2.2z"/></g>',
  cone: () => '<path d="M16 3 4.5 23.5c0 2.8 5 5 11.5 5z"/><path class="lo" d="M16 3v25.5c6.5 0 11.5-2.2 11.5-5z"/><path class="hi" d="M16 3 8.2 26.7C5.9 25.8 4.5 24.7 4.5 23.5z"/>',
}
let serial = 0
/** La figura de una IA. El color lo pone `--c` en ella o en cualquiera de sus padres. */
export const badge = (shape, cls = "") => `<svg class="shape ${cls}" viewBox="0 0 32 32" aria-hidden="true">${(PARTS[shape] ?? PARTS.cube)(`f${++serial}`)}</svg>`

/** Las IAs que han pasado por aquí: nombre → { name, color, shape, ops, current, focus, seen, pulse, holds }. `ops`: las de este documento. */
export const agents = new Map()
const nobody = { name: "", color: "#8f86a8", shape: "cube" }

/** Apunta a una IA, o completa lo que se sabe de ella. */
export function meet(rec) {
  let a = agents.get(rec.name)
  if (!a) {
    a = { name: rec.name, color: rec.color ?? nobody.color, shape: rec.shape ?? "cube", ops: 0, current: null, focus: null, seen: 0, pulse: [], holds: [], here: false, came: 0 }
    agents.set(rec.name, a)
    bus.emit("agent", a)
  }
  if (rec.color) a.color = rec.color
  if (rec.shape) a.shape = rec.shape
  if (rec.holds) a.holds = rec.holds
  if (rec.here !== undefined) {
    if (rec.here && !a.here) a.came = Date.now()
    a.here = rec.here
  }
  return a
}
/** Apunta que una IA ha hecho `n` cosas en ese momento. */
export const worked = (a, n = 1, time = Date.now()) => void a.pulse?.push({ time, n })
/** Las que están conectadas ahora, primero la última que ha llegado. */
export const connected = () => [...agents.values()].filter((a) => a.here).sort((a, b) => b.came - a.came)
/** La que lleva el trabajo: la última que ha hecho algo. */
export const leading = () => [...agents.values()].filter((a) => a.ops || a.pulse.length).sort((a, b) => (b.pulse.at(-1)?.time ?? 0) - (a.pulse.at(-1)?.time ?? 0) || b.ops - a.ops)[0]
/** Se han ido todas: el motor es otro. */
export function forget() {
  for (const a of agents.values()) bus.emit("gone", a)
  agents.clear()
}
/** Quién tiene reservada una pieza (ella o algo de lo que cuelga). `up`: de un id, el de su padre. */
export function holder(id, up) {
  const list = [...agents.values()].filter((a) => a.holds.length)
  for (let at = id, n = 0; list.length && at && n < 64; at = up(at), n++) for (const a of list) if (a.holds.some((h) => h === at || spans(h, at))) return a
  return null
}
/** ¿Cae un id en un rango («roca.2..40»)? */
const spans = (range, id) => {
  const r = /^(.+)\.(\d+)\.\.(\d+)$/.exec(range), i = r && id.startsWith(`${r[1]}.`) ? Number(id.slice(r[1].length + 1)) : NaN
  return i >= Number(r?.[2]) && i <= Number(r?.[3])
}
export const who = (name) => agents.get(name) ?? { ...nobody, name: name ?? "" }
/** El motor abre proyectos y crea documentos en su propio nombre: no es una IA y no lleva tarjeta. */
export const isAgent = (name) => !!name && name !== "kulture"
