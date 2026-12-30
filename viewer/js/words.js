// El idioma de lo que lee la persona: español o inglés. Los textos se escriben en español, y su traducción está en en.js.
// Lo elige el servidor, que sabe en cuál está el ordenador, y lo deja puesto en <html lang>.

import { EN, RULES } from "./en.js"

const page = globalThis.document?.documentElement
export const lang = page?.lang === "en" ? "en" : "es"

/** Un texto que ya viene hecho: del motor, o elegido entre varios. El que no se conoce (el nombre que puso una IA) sale tal cual. */
export function say(text) {
  if (lang === "es" || !text) return text
  const known = EN[text]
  if (known !== undefined) return known
  // Varias operaciones seguidas: «Crear caja, Crear esfera…»
  const list = text.replace(/…$/, "").split(", ")
  if (list.length > 1 && list.every((t) => EN[t] !== undefined)) return list.map((t) => EN[t]).join(", ") + (text.endsWith("…") ? "…" : "")
  for (const [re, to] of RULES) if (re.test(text)) return text.replace(re, (...m) => to.replace(/\$(\d)/g, (_, i) => say(m[i]) ?? ""))
  return text
}
/** Un texto con huecos: tell`Paso ${1} de ${9}`. En el diccionario, cada hueco es {0}, {1}…, y puede cambiar de sitio. */
export function tell(parts, ...values) {
  const key = parts.reduce((s, p, i) => `${s}{${i - 1}}${p}`), text = lang === "es" ? key : EN[key] ?? key
  return text.replace(/\{(\d)\}/g, (_, i) => values[i])
}

/** La página: sus textos y lo que se lee al pasar por encima o con un lector de pantalla. */
if (page && lang === "en") {
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT), put = (s) => { const w = s.trim(); return w && EN[w] !== undefined ? s.replace(w, EN[w]) : s }
  while (walk.nextNode()) if (!/^(SCRIPT|STYLE)$/.test(walk.currentNode.parentElement.tagName)) walk.currentNode.data = put(walk.currentNode.data)
  for (const el of page.querySelectorAll("[title], [aria-label], [placeholder], [alt], [content]")) for (const a of ["title", "aria-label", "placeholder", "alt", "content"]) if (el.hasAttribute(a)) el.setAttribute(a, put(el.getAttribute(a)))
}
// Hasta aquí la página no se enseña en inglés: se vería un instante en español
page?.classList.add("is-told")
