// Las imágenes y los vídeos: lo que se está calculando, lo último que ha mirado una IA y los renders anteriores del documento,
// que se pueden ampliar y comparar entre sí. Un vídeo se ve moverse aquí mismo, sin sonido y en bucle.

import { $, bus, dec, esc, rewrite, when } from "./dom.js"
import { at } from "./place.js"
import { session } from "./session.js"
import { say, tell } from "./words.js"

/** La imagen de algo guardado; de un vídeo, su portada. */
const picture = (r, w) => at(`/api/picture?file=${encodeURIComponent(r.file)}&v=${r.time}${w ? `&w=${w}` : ""}`)
const movie = (r) => at(`/api/video?file=${encodeURIComponent(r.file)}&v=${r.time}`)
export { picture }
const still = matchMedia("(prefers-reduced-motion: reduce)")
/** Pone un vídeo en marcha, o lo quita. A quien no quiere movimiento se le enseña la portada. */
function screen(video, r) {
  const src = r ? movie(r) : ""
  video.hidden = !r
  if ((video.dataset.src ?? "") === src) return
  video.dataset.src = src
  if (!r) return video.pause(), video.removeAttribute("src"), video.load()
  video.poster = picture(r, 1024)
  video.src = src
  if (!still.matches) video.play().catch(() => {})
}

/** Lo guardado en proyectos/: lo piden también la lista de proyectos y la bienvenida. */
export const shelf = { projects: [], renders: [], loading: null }
export function loadShelf() {
  shelf.loading ??= fetch(at("/api/shelf")).then((r) => r.json()).then((s) => {
    Object.assign(shelf, { projects: s.projects ?? [], renders: s.renders ?? [] })
    bus.emit("shelf")
  }).catch(() => {}).finally(() => (shelf.loading = null))
  return shelf.loading
}

// ------------------------------------------------------------------ panel
const panel = $("render"), image = $("render-img"), film = $("render-film"), state = { tab: "render", job: null, look: null }
const shownName = () => (session.mode === "project" ? session.project.name : session.name)
const mine = () => shelf.renders.filter((r) => r.project === shownName())

function draw() {
  const { tab, job, look } = state, list = mine(), live = tab === "render" && job && session.mode !== "project" ? job : null
  for (const b of panel.querySelectorAll("[role=tab]")) {
    b.setAttribute("aria-selected", String(b.dataset.tab === tab))
    b.tabIndex = b.dataset.tab === tab ? 0 : -1
  }
  $("tab-look").hidden = !look
  const busy = live?.status === "running", first = list[0]
  // Mientras prepara la escena aún no hay imagen que pedir
  // Un vídeo acabado se ve moverse; mientras se rueda, su último fotograma
  const shown = tab === "look" || busy ? null : live ? list.find(isNow) : first, reel = shown?.video ? shown : null
  screen(film, reel)
  const src = tab === "look" ? look && at(`/api/look.png?v=${look.look}`) : reel ? picture(reel, 640) : live && (live.samples || !busy) ? at(`/api/render.png?job=${encodeURIComponent(live.job)}&v=${live.samples ?? 0}-${live.status}`) : live ? null : first && picture(first)
  if (src && image.dataset.src !== src) {
    image.dataset.src = src
    const next = new Image()
    next.onload = () => {
      if (image.dataset.src !== src) return
      image.src = src
      const ratio = next.naturalWidth / next.naturalHeight || 1.5
      $("render-open").style.setProperty("--ratio", String(ratio))
      // Una imagen casi igual de ancha que el hueco lo llena; una hoja de vistas o un retrato se ven enteros
      image.classList.toggle("is-whole", ratio < 1.3 || ratio > 2.2)
    }
    // El motor ya no la tiene: lo último que se guardó, o nada, mejor que un hueco
    next.onerror = () => {
      if (image.dataset.src !== src || state.job !== live || !live || busy) return
      state.job = null
      blank()
      draw()
    }
    next.src = src
  }
  $("render-open").hidden = !src && !image.getAttribute("src")
  $("render-none").hidden = !!src || busy || (!src && !!live)
  bus.emit("content", { panel: "render", some: !!src || busy || !!live || !!look || list.length > 0 })
  const bar = $("render-bar")
  bar.hidden = !busy
  if (busy) bar.firstElementChild.style.transform = `scaleX(${live.of ? (live.samples ?? 0) / live.of : 0})`
  const secs = live?.seconds ? `, ${dec(live.seconds)} s` : ""
  $("render-status").textContent = tab === "look" ? tell`Lo último que ha mirado ${look?.agent ?? say("una IA")}`
    : live ? (busy ? (live.samples ? (live.video ? tell`Rodando: ${live.samples} de ${live.of} fotogramas${secs}` : tell`Calculando: ${live.samples} de ${live.of} muestras${secs}`) : say(live.video ? "Preparando el vídeo…" : "Preparando la escena…")) : live.status === "done" ? (live.video ? tell`Terminado: ${live.samples} fotogramas${secs}` : tell`Terminado: ${live.samples} muestras${secs}`) : say(live.status === "cancelled" ? "Cancelado" : "No ha salido"))
    : first ? (first.video ? tell`Un vídeo, de ${when(first.time)}` : tell`El último, de ${when(first.time)}`) : ""
  rewrite($("render-past"), tab === "render" ? list.filter((r, i) => (live ? !isNow(r) : i > 0)).slice(0, 8).map((r) => `<li><button type="button" class="${r.video ? "is-film" : ""}" data-file="${esc(r.file)}" title="${r.video ? say("Vídeo: ") : ""}${esc(r.name)}, ${when(r.time)}"><img src="${picture(r, 240)}" alt="Render ${esc(r.name)}" width="120" height="80" loading="lazy"></button></li>`).join("") : "")
}
panel.querySelector("[role=tablist]").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]")
  if (b) pick(b.dataset.tab)
})
panel.querySelector("[role=tablist]").addEventListener("keydown", (e) => {
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && state.look) {
    pick(state.tab === "render" ? "look" : "render")
    panel.querySelector("[aria-selected=true]").focus()
  }
})
const blank = () => {
  image.removeAttribute("src")
  delete image.dataset.src
}
function pick(tab) {
  state.tab = tab
  blank()
  draw()
}
bus.on("render", (e) => {
  if (!e.job) return
  if (e.status === "running" && state.tab !== "render" && !e.samples) state.tab = "render"
  state.job = state.job?.job === e.job ? { ...state.job, ...e } : e
  draw()
})
bus.on("look", (e) => {
  state.look = e
  if (!state.job && !mine().length) state.tab = "look"
  draw()
})
bus.on("file", (e) => {
  if (e.job && state.job?.job === e.job) state.job.saved = e.saved
  if (e.kind === "render" || e.kind === "save") loadShelf()
})
/** ¿Es este el render que se acaba de hacer? Se enseña en grande, no otra vez en pequeño. */
const isNow = (r) => !!state.job?.saved && r.file.endsWith(`/${state.job.saved}`)
bus.on("shelf", draw)
const seen = { engine: 0, doc: 0, view: "" }
bus.on("session", () => {
  // Otro motor: lo que se estaba calculando o mirando era del anterior
  if (seen.engine !== session.engine) Object.assign(state, { tab: "render", job: null, look: null })
  // Otro documento: sus renders son otros, y el motor sabe cuáles por el nombre que tiene ahora
  if (seen.doc !== session.doc) {
    if (state.job && state.job.document !== session.name) state.job = null
    if (state.look && state.look.doc !== session.doc) Object.assign(state, { look: null, tab: "render" })
    loadShelf()
  }
  const view = `${session.doc} ${session.project?.file ?? ""}`
  if (seen.view !== view) blank()
  const same = seen.view === view
  Object.assign(seen, { engine: session.engine, doc: session.doc, view })
  if (!same) draw()
})

// ------------------------------------------------------------------ a pantalla completa
const box = $("gallery"), A = $("gallery-a"), B = $("gallery-b"), F = $("gallery-film")
const open = { list: [], at: 0, against: -1 }
/** Amplía una imagen o un vídeo. `list`: { src, thumb, name, note, film }: con `film`, es un vídeo guardado. */
function enlarge(list, at) {
  Object.assign(open, { list, at, against: -1 })
  if (!box.open) box.showModal()
  drawBox()
}
function drawBox() {
  const { list, at, against } = open, it = list[at], other = list[against]
  screen(F, it.film)
  A.hidden = !!it.film
  if (it.film) A.removeAttribute("src")
  else A.src = it.src
  A.alt = it.name
  box.classList.toggle("is-comparing", !!other)
  if (other) B.src = other.src
  $("gallery-name").innerHTML = other ? tell`<b>${esc(other.name)}</b> frente a <b>${esc(it.name)}</b>` : `<b>${esc(it.name)}</b> <span class="soft">${esc(it.note ?? "")}</span>`
  // Se comparan imágenes: dos vídeos a la vez no se siguen
  $("gallery-compare").hidden = !!it.film || rival(at) < 0
  $("gallery-compare").setAttribute("aria-pressed", String(!!other))
  $("gallery-back").disabled = at >= list.length - 1
  $("gallery-next").disabled = at <= 0
  rewrite($("gallery-list"), list.length > 1 ? list.map((r, i) => `<li><button type="button" data-i="${i}" aria-current="${i === at}" class="${i === against ? "is-other" : ""}${r.film ? " is-film" : ""}" title="${esc(r.name)}"><img src="${r.thumb}" alt="${esc(r.name)}" width="96" height="64" loading="lazy"></button></li>`).join("") : "")
}
const past = () => mine().map((r) => ({ src: picture(r), thumb: picture(r, 240), name: r.name, note: when(r.time), ...(r.video ? { film: r } : {}) }))
/** Contra qué se compara la de ese sitio si no se dice: la imagen anterior a ella o, si no hay, la siguiente. */
function rival(at) {
  const { list } = open
  for (let i = at + 1; i < list.length; i++) if (!list[i].film) return i
  for (let i = at - 1; i >= 0; i--) if (!list[i].film) return i
  return -1
}
$("render-open").addEventListener("click", () => {
  const list = past(), src = image.getAttribute("src"), saved = state.tab === "look" ? -1 : mine().findIndex((r) => picture(r) === src || picture(r, 640) === src || isNow(r))
  if (saved >= 0) enlarge(list, saved)
  else enlarge([{ src, thumb: src, name: say(state.tab === "look" ? "Lo que ha mirado la IA" : "Render de ahora"), note: $("render-status").textContent }, ...(state.tab === "look" ? [] : list)], 0)
})
$("render-past").addEventListener("click", (e) => {
  const file = e.target.closest("[data-file]")?.dataset.file
  if (file) enlarge(past(), mine().findIndex((r) => r.file === file))
})
$("gallery-list").addEventListener("click", (e) => {
  const i = Number(e.target.closest("[data-i]")?.dataset.i)
  if (Number.isNaN(i)) return
  // Comparando, se elige contra cuál
  if (open.against >= 0 && i !== open.at && !open.list[i].film) open.against = i
  else if (open.against < 0 || open.list[i].film) Object.assign(open, { at: i, against: -1 })
  drawBox()
})
const move = (by) => {
  const to = open.at + by
  if (to < 0 || to >= open.list.length) return
  open.at = to
  if (open.against === to || open.list[to].film) open.against = -1
  drawBox()
}
$("gallery-back").addEventListener("click", () => move(1))
$("gallery-next").addEventListener("click", () => move(-1))
$("gallery-close").addEventListener("click", () => box.close())
$("gallery-compare").addEventListener("click", () => {
  open.against = open.against >= 0 ? -1 : rival(open.at)
  drawBox()
})
box.addEventListener("click", (e) => e.target === box && box.close())
// Cerrada, no se queda sonando por detrás
box.addEventListener("close", () => screen(F, null))
box.addEventListener("keydown", (e) => {
  // En el vídeo las flechas son suyas: adelantan y atrasan
  if (e.target.id === "gallery-cut" || e.target === F) return
  if (e.key === "ArrowLeft") move(1)
  if (e.key === "ArrowRight") move(-1)
})
const cut = $("gallery-cut")
cut.addEventListener("input", () => box.style.setProperty("--cut", `${cut.value}%`))
