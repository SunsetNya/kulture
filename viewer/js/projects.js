// Los proyectos guardados: la lista que se abre desde el nombre del documento y la bienvenida cuando no hay nada en marcha.
// Abrir uno es solo para mirarlo: las IAs siguen con el suyo.

import { $, bus, esc, rewrite, when } from "./dom.js"
import { loadShelf, picture, shelf } from "./gallery.js"
import { agents, connected } from "./identity.js"
import { arrivals, objects } from "./model.js"
import { goLive, openProject, session } from "./session.js"
import { lang, say, tell } from "./words.js"

const pop = $("projects"), button = $("doc")
const size = (b) => (b > 1e6 ? `${(b / 1e6).toLocaleString(lang, { maximumFractionDigits: 1 })} MB` : `${Math.ceil(b / 1e3)} kB`)
const cover = (p) => picture({ file: p.cover ?? p.file, time: p.time }, 420)
const card = (p) =>
  `<li><button type="button" class="project" data-file="${esc(p.file)}" data-name="${esc(p.name)}" aria-current="${session.project?.file === p.file}">` +
  `<span class="project__cover"><img src="${cover(p)}" alt="" width="210" height="140" loading="lazy" onerror="this.remove()"></span>` +
  `<b>${esc(p.name)}</b><span class="soft">${when(p.time)}, ${size(p.bytes)}</span></button></li>`

function draw() {
  // Los que empiezan por «_» son borradores y pruebas: al final
  const projects = [...shelf.projects].sort((a, b) => a.name.startsWith("_") - b.name.startsWith("_"))
  rewrite($("project-list"), projects.length ? projects.map(card).join("") : `<li class="nothing">${say("Cuando una IA guarde un modelo, aparecerá aquí.")}</li>`)
  rewrite($("welcome-list"), projects.slice(0, 6).map(card).join(""))
  $("welcome-saved").hidden = !projects.length
}
bus.on("shelf", draw)

pop.addEventListener("toggle", (e) => {
  button.setAttribute("aria-expanded", String(e.newState === "open"))
  // Las portadas que falten no pueden hacer cola delante de lo que se acaba de pulsar
  if (e.newState !== "open") for (const i of pop.querySelectorAll("img")) { if (!i.complete) { i.dataset.src = i.src; i.removeAttribute("src") } }
  else {
    for (const i of pop.querySelectorAll("img[data-src]")) { i.src = i.dataset.src; delete i.dataset.src }
    loadShelf()
  }
})
for (const list of [$("project-list"), $("welcome-list")]) list.addEventListener("click", (e) => {
  const b = e.target.closest("[data-file]")
  if (!b) return
  pop.hidePopover()
  openProject(b.dataset.file, b.dataset.name)
})
$("project-live").addEventListener("click", () => {
  pop.hidePopover()
  goLive()
})

let progress = 0
/** Mientras se abre un proyecto grande, por dónde va: si no, parece que no ha pasado nada. */
function telling() {
  const on = session.mode === "project" && session.opening, p = $("opening"), many = (n) => n.toLocaleString(lang)
  p.hidden = !on
  if (on) p.textContent = arrivals.asked ? tell`Abriendo «${session.project.name}»: ${many(arrivals.came)} de ${many(arrivals.asked)} piezas` : tell`Abriendo «${session.project.name}»…`
  if (on && !progress) progress = setInterval(telling, 250)
  if (!on && progress) progress = clearInterval(progress) ?? 0
}
function status() {
  telling()
  const { mode, online, loaded, loading, opening, project, name, dirty, busy } = session, title = say(mode === "project" ? project.name : name)
  $("doc-name").textContent = title || "Kulture"
  document.title = title ? `${title} · Kulture` : "Kulture"
  $("doc").title = say(dirty && mode !== "project" ? "Hay cambios sin guardar. Pulsa para ver los proyectos" : "Ver los proyectos guardados")
  $("doc").classList.toggle("is-dirty", dirty && mode !== "project")
  const live = $("live")
  live.dataset.state = !online ? (loaded ? "off" : "wait") : mode === "live" ? (busy || loading ? "busy" : "on") : opening ? "opening" : mode
  $("live-text").textContent = say(!online ? (loaded ? "Sin conexión" : "Conectando") : mode === "live" ? (loading ? "Cargando" : "En directo") : mode === "replay" ? "Repetición" : opening ? "Abriendo" : "Guardado")
  $("project-live").hidden = mode === "live"
  $("lost").hidden = online || !loaded
  // Sin nada que ver: cómo conectar una IA o, si ya hay una, que se le puede pedir algo
  const empty = loaded && mode === "live" && !objects.size, [ai] = connected()
  $("welcome").hidden = !empty || !!ai
  $("starting").hidden = !empty || !ai
  if (ai) $("starting").textContent = [...agents.values()].some((a) => a.current) ? say("Esperando la primera pieza…") : tell`${ai.name} se ha conectado. Ya puedes pedirle algo.`
  document.body.classList.toggle("is-empty", empty && !ai)
  if (!$("welcome").hidden && !shelf.projects.length) loadShelf()
}

/** La frase para conectar una IA, desde la bienvenida o desde donde irían las tarjetas. `told`: dónde se dice que ya está. */
async function copyPhrase(told, back) {
  try {
    await navigator.clipboard.writeText($("example").firstElementChild.textContent)
    told.textContent = say("Copiado")
  } catch {
    told.textContent = say("No se pudo copiar")
  }
  setTimeout(() => (told.textContent = back), 2200)
}
$("example").addEventListener("click", () => copyPhrase($("example-done"), say("Copiar")))
$("agents").addEventListener("click", (e) => {
  const b = e.target.closest("[data-join]")
  if (b) copyPhrase(b.querySelector("[role=status]"), say("Copiar la frase"))
})
bus.on("session", status)
bus.on("agents", status)
bus.on("scene", status)
bus.on("shelf", status)
draw()
status()
