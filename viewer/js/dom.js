// Lo pequeño que usan todos los módulos del visor: buscar elementos, textos, iconos y avisos entre módulos.

import { lang, say, tell } from "./words.js"

export const $ = (id) => document.getElementById(id)
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
/** ¿Ha pedido la persona menos movimiento? Se mira cada vez: puede cambiarlo con el visor abierto. */
export const calm = matchMedia("(prefers-reduced-motion: reduce)")

const whole = new Intl.NumberFormat(lang, { useGrouping: "always" }), one = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 })
export const num = (n) => whole.format(Math.round(n))
export const dec = (n) => one.format(n)
/** "1 cara", "2.288 caras" */
export const count = (n, name, many = `${name}s`) => `${num(n)} ${say(n === 1 ? name : many)}`
/** Una medida en la unidad en que se dice: 4 mm, 32 cm, 1,4 m */
export const length = (m) => (m >= 1 ? `${dec(m)} m` : m >= 0.0095 ? `${dec(m * 100)} cm` : `${dec(m * 1000)} mm`)
/** Tres medidas en una sola unidad: 32 × 13 × 24 cm */
export function dims(size) {
  const top = Math.max(...size), [k, unit] = top >= 1 ? [1, "m"] : top >= 0.0095 ? [100, "cm"] : [1000, "mm"]
  const f = new Intl.NumberFormat(lang, { maximumFractionDigits: unit === "m" ? 2 : 1 })
  return `${size.map((v) => f.format(v * k)).join(" × ")} ${unit}`
}
export const clock = (t) => new Date(t).toLocaleTimeString(lang, { hour12: false })
const plain = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
/** Cómo se llama algo para una persona: el nombre que le puso la IA y, si hay varios iguales, su número. */
export function called({ id, name }) {
  if (!name) return id
  const base = plain(name).replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "")
  return base === id ? name : id.startsWith(`${base}.`) ? `${name} ${id.slice(base.length + 1)}` : id
}
/** ¿Está lo que se busca, sin mirar acentos ni mayúsculas? */
export const matches = (text, words) => plain(text).includes(plain(words))
/** "hoy, 13:27", "ayer, 9:05", "17 dic" */
export function when(t) {
  const d = new Date(t), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), back = Math.round((day(new Date()) - day(d)) / 864e5)
  const hour = d.toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" })
  return back === 0 ? tell`hoy, ${hour}` : back === 1 ? tell`ayer, ${hour}` : d.toLocaleDateString(lang, { day: "numeric", month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) })
}

// ------------------------------------------------------------------ avisos entre módulos
const heard = new Map()
export const bus = {
  on(name, fn) {
    heard.set(name, [...(heard.get(name) ?? []), fn])
  },
  emit(name, data) {
    for (const fn of heard.get(name) ?? []) fn(data)
  },
}

/** Llama a `fn` una sola vez por fotograma aunque se lo pidan muchas. */
export function batched(fn) {
  let due = false
  return () => {
    if (due) return
    due = true
    requestAnimationFrame(() => {
      due = false
      fn()
    })
  }
}

const MARKS = ["id", "fold", "agent", "file", "i", "clip"]
/** Vuelve a escribir una lista sin que quien va con el teclado pierda su sitio. */
export function rewrite(list, html) {
  const at = list.contains(document.activeElement) ? document.activeElement : null, key = at && MARKS.find((k) => at.dataset[k] !== undefined), value = key && at.dataset[key]
  list.innerHTML = html
  if (key) [...list.querySelectorAll(`[data-${key}]`)].find((el) => el.dataset[key] === value)?.focus({ preventScroll: true })
}

/** Lo que la persona dejó elegido la última vez (paneles, malla…). Sin almacén, vale lo de siempre. */
export const memory = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(`kulture.${key}`)) ?? fallback
    } catch {
      return fallback
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`kulture.${key}`, JSON.stringify(value))
    } catch {
      // Navegación privada: no se recuerda, y ya está
    }
  },
}

// ------------------------------------------------------------------ iconos (24 × 24, de trazo)
const PATHS = {
  pieces: '<path d="m12 3 9 4.8-9 4.8-9-4.8z"/><path d="m3.6 12.2 8.4 4.5 8.4-4.5"/><path d="m3.6 16.5 8.4 4.5 8.4-4.5"/>',
  activity: '<path d="M2.5 12.5h4l3-8 5 15 3-7h4"/>',
  render: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3.5 16.5 4.7-4.6 3.6 3.4 3.7-4.3 5 5"/><circle cx="8.6" cy="8.6" r="1.4"/>',
  mesh: '<path d="m12 2.8 8 4.5v9.4l-8 4.5-8-4.5V7.3z"/><path d="m4.3 7.5 7.7 4.3 7.7-4.3M12 11.8v9"/>',
  empty: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.4l2.3 2.5h7.3A2.5 2.5 0 0 1 21 10v6.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  copies: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 5.2A2.4 2.4 0 0 0 13.8 4H6.5A2.5 2.5 0 0 0 4 6.5v7.3A2.4 2.4 0 0 0 5.2 16"/>',
  light: '<path d="M9.2 17.2a6.4 6.4 0 1 1 5.6 0v1.6H9.2z"/><path d="M10 21.4h4"/>',
  camera: '<rect x="2.8" y="6.5" width="13" height="11" rx="2.5"/><path d="m15.8 11 5.4-3v8l-5.4-3"/>',
  rig: '<circle cx="6.2" cy="17.8" r="2.7"/><circle cx="17.8" cy="6.2" r="2.7"/><path d="m8.2 15.9 7.7-7.7"/>',
  volume: '<path d="M7.2 19.5a4.4 4.4 0 0 1-.7-8.7 5.6 5.6 0 0 1 10.8-1.6 5.2 5.2 0 0 1-.6 10.3z"/><path d="M9.5 15.8c1.6-1 3.4 1 5 0"/>',
  component: '<path d="M4 7h9M17.5 7H20M4 17h2.5M11 17h9"/><circle cx="15.2" cy="7" r="2.3"/><circle cx="8.7" cy="17" r="2.3"/>',
  curve: '<path d="M3.6 17.6c4.6 1.6 5.8-1.6 7.2-5.6s3.6-7.4 9.4-5.4"/><circle cx="3.9" cy="17.6" r="1.5" class="solid"/>',
  chevron: '<path d="m6 9.5 6 6 6-6"/>',
  play: '<path class="solid" d="M8 5.4v13.2a.9.9 0 0 0 1.4.75l10-6.6a.9.9 0 0 0 0-1.5l-10-6.6A.9.9 0 0 0 8 5.4z"/>',
  pause: '<path class="solid" d="M7 5h3.4v14H7zM13.6 5H17v14h-3.4z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 4.8 5 13.2 0 18M12 3c-5 4.8-5 13.2 0 18"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2" class="solid"/>',
  lens: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v7M20.3 10l-6.6 2.3M17 19l-4-5.7M7 19l4-5.7M3.7 10l6.6 2.3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  shine: '<path d="M12 3.5 13.9 9l5.6 2-5.6 2L12 18.5 10.1 13l-5.6-2 5.6-2zM19 16.5v4M17 18.5h4"/>',
  mouse: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v3.5"/>',
  expand: '<path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5"/>',
  compare: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M12 3v18M8.5 10 6.5 12l2 2M15.5 10l2 2-2 2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  hide: '<path d="M4 4l16 16M9.5 5.9A9.5 9.5 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.7 3.4M6.3 7.5A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9.5 9.5 0 0 0 4.2-1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  gear: '<path d="M4 7h9M17.5 7H20M4 17h2.5M11 17h9"/><circle cx="15.2" cy="7" r="2.3"/><circle cx="8.7" cy="17" r="2.3"/>',
  back: '<path d="m14.5 6-6 6 6 6"/>',
  next: '<path d="m9.5 6 6 6-6 6"/>',
}
export const icon = (name, cls = "") => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] ?? PATHS.mesh}</svg>`
