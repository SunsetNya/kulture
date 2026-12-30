// Los trabajos abiertos a la vez en este ordenador: cada IA puede llevar el suyo, y aquí se pasa de uno a otro sin salir de la ventana. Arriba, una pestaña por cada
// uno; y «Ver todos», con lo último que se ha visto de cada cual.

import { $, bus, esc, icon, memory, rewrite } from "./dom.js"
import { badge } from "./identity.js"
import { objects } from "./model.js"
import { OTHER, pageOf } from "./place.js"
import { session } from "./session.js"
import { thumbnail } from "./stage.js"
import { say, tell } from "./words.js"

const bar = $("works"), all = $("all-works"), NOW = 12_000
let list = [], welcomed = false

const here = (w) => (OTHER ? w.port === OTHER : w.own)
const busy = (w) => w.open && (w.agents.some((a) => a.current) || Date.now() - w.changed < NOW)
/** El de aquí no cuenta si está vacío: nadie está trabajando en él. */
const worth = (w) => !w.own || w.objects > 0 || w.agents.length > 0
/** Mientras no le pongan nombre, se le conoce por la IA que lo lleva. */
const title = (w) => (w.name === "sin-titulo" ? w.agents[0]?.name ?? say("Sin título") : w.name) || "Kulture"
/** De los que su IA no ha mirado todavía, cómo estaban la última vez que se entró a verlos. */
const shots = memory.get("works", {}), shot = (w) => (shots[w.port]?.name === w.name ? shots[w.port].src : null)
const image = (w) => (w.picture === null ? shot(w) : `/api/works/${w.port}.png?v=${w.picture}`)
function keep() {
  const w = list.find(here)
  if (!w || w.picture !== null || !session.loaded || !session.online || session.mode !== "live" || !objects.size || document.hidden) return
  shots[w.port] = { name: w.name, src: thumbnail(), time: Date.now() }
  // Las de hace más de un día son de trabajos que ya no están
  for (const [port, s] of Object.entries(shots)) if (Date.now() - s.time > 864e5) delete shots[port]
  memory.set("works", shots)
}
function ago(t) {
  const m = Math.floor((Date.now() - t) / 60e3)
  return m < 1 ? say("Hace un momento") : m < 60 ? tell`Hace ${m} min` : tell`Hace ${Math.floor(m / 60)} h`
}
const state = (w) => (!w.open ? "paused" : busy(w) ? "busy" : "idle")
const status = (w) => (!w.open ? say("En pausa") : busy(w) ? say(w.agents.find((a) => a.current)?.current ?? "Trabajando ahora") : ago(w.changed))
const faces = (w) => w.agents.slice(0, 3).map((a) => `<span style="--c:${esc(a.color)}" title="${esc(a.name)}">${badge(a.shape)}</span>`).join("")

const tab = (w) =>
  `<li><a class="work" href="${pageOf(w)}" data-id="${w.port}" data-state="${state(w)}"${here(w) ? ' aria-current="page"' : ""} title="${esc(`${title(w)} · ${status(w)}`)}">` +
  `<i></i><b>${esc(title(w))}</b>${faces(w)}</a></li>`
const card = (w) =>
  `<li><a class="workcard" href="${pageOf(w)}" data-id="${w.port}" data-state="${state(w)}"${here(w) ? ' aria-current="page"' : ""}>` +
  `<span class="workcard__view">${image(w) === null ? `<span class="workcard__none">${icon("mesh")}</span>` : `<img src="${image(w)}" alt="">`}</span>` +
  `<span class="workcard__line"><i></i><b>${esc(title(w))}</b>${faces(w)}</span>` +
  `<span class="soft">${esc([w.name === "sin-titulo" ? null : w.agents[0]?.name, status(w)].filter(Boolean).join(" · "))}</span></a></li>`

function draw() {
  const shown = list.filter(worth), many = shown.length > 1 || (shown.length === 1 && !here(shown[0])) || (!!OTHER && shown.length > 0)
  if (bar.hidden === many) {
    bar.hidden = !many
    bus.emit("resize")
  }
  if (!many) return
  rewrite($("work-tabs"), shown.map(tab).join(""))
  $("works-count").textContent = String(shown.length)
  if (all.matches(":popover-open")) cards(shown)
}
/** Las tarjetas que ya están se quedan, para que las imágenes no parpadeen al cambiar. */
function cards(shown) {
  const box = $("work-cards"), old = new Map([...box.children].map((li) => [li.firstElementChild.dataset.id, li])), next = shown.map((w) => {
    const li = document.createElement("template"), was = old.get(String(w.port))
    li.innerHTML = card(w)
    const fresh = li.content.firstElementChild
    if (!was) return fresh
    const [a, b] = [was.querySelector("img"), fresh.querySelector("img")]
    if (a && b) {
      // La nueva entra cuando ya ha llegado
      if (a.getAttribute("src") !== b.getAttribute("src")) { const src = b.getAttribute("src"), pre = new Image(); pre.onload = () => a.isConnected && (a.src = src); pre.src = src }
      b.replaceWith(a)
    }
    if (was.contains(document.activeElement)) requestAnimationFrame(() => fresh.firstElementChild.focus({ preventScroll: true }))
    return fresh
  })
  box.replaceChildren(...next)
}

let timer = 0
async function look() {
  clearTimeout(timer)
  try {
    const r = await (await fetch("/api/works")).json()
    if (r.ok) {
      list = r.works
      draw()
      away()
      // Al abrir Kulture, si aquí no hay nada y las IAs están trabajando en otros, lo primero que se ve son esos
      if (!welcomed && session.loaded) {
        welcomed = true
        if (!OTHER && !objects.size && list.filter((w) => !w.own && w.open).length) all.showPopover()
      }
    }
  } catch {
    // Kulture se ha cerrado: ya lo dice el aviso de la página
  }
  if (!document.hidden) timer = setTimeout(look, all.matches(":popover-open") ? 2000 : 3500)
}
document.addEventListener("visibilitychange", () => !document.hidden && look())
all.addEventListener("toggle", (e) => {
  $("open-works").setAttribute("aria-expanded", String(e.newState === "open"))
  if (e.newState === "open") {
    cards(list.filter(worth))
    look()
  }
})
/** El que ya se está viendo no se vuelve a cargar: solo se cierra la lista. */
for (const box of [$("work-tabs"), $("work-cards")]) box.addEventListener("click", (e) => {
  const a = e.target.closest("a[aria-current]")
  if (a) {
    e.preventDefault()
    if (all.matches(":popover-open")) all.hidePopover()
  }
})
/** Con Alt y las flechas, el de al lado. */
addEventListener("keydown", (e) => {
  if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || bar.hidden) return
  const shown = list.filter(worth), i = shown.findIndex(here), next = shown.at((i < 0 ? 0 : i + (e.key === "ArrowRight" ? 1 : shown.length - 1)) % shown.length)
  e.preventDefault()
  if (next && !here(next)) location.href = pageOf(next)
})
/** En pausa: lo último que se vio de él y quién lo llevaba, mientras no vuelva. */
function away() {
  const w = OTHER && list.find(here), img = $("away"), paused = w && !session.online && !session.loaded, by = w?.agents[0]?.name
  if (w && (session.leader !== by || session.away !== w.name)) {
    Object.assign(session, { leader: by, away: w.name })
    bus.emit("leader")
  }
  if (paused && !img.src && image(w)) img.src = image(w)
  img.hidden = !paused || !img.src
}
bus.on("session", () => {
  away()
  if (session.loaded && !welcomed) look()
})
setInterval(keep, 15_000)
// Y una nada más verlo: puede cerrarse antes
let first = 0
bus.on("scene", () => (first ||= setTimeout(keep, 2500)))
look()
