// Arranque del visor: une los módulos, los mandos de la vista, los paneles que se abren y se pliegan, y el teclado.

import { $, bus, icon, memory } from "./dom.js"
import { filmState, playFilm } from "./film.js"
import { loadShelf } from "./gallery.js"
import { hover, select, selection } from "./marks.js"
import { objects, pieceAt, setBones, setWire } from "./model.js"
import "./panels.js"
import "./projects.js"
import "./settings.js"
import { connect, goLive, play, session, showStep } from "./session.js"
import { camera, following, lookThrough, setFollow, setFree, setView } from "./stage.js"
import "./timeline.js"

for (const el of document.querySelectorAll("svg[data-icon]")) el.outerHTML = icon(el.dataset.icon)

// ------------------------------------------------------------------ vistas
const views = $("views")
views.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]")
  if (b) goTo(b.dataset.view)
})
function goTo(name) {
  if (name !== "camera") return setView(name)
  const rec = objects.get(session.camera)?.rec
  if (rec?.camera) lookThrough(rec, session.aspect)
}
bus.on("view", (name) => {
  for (const b of views.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === name))
})
const press = (id, on) => $(id).setAttribute("aria-pressed", String(on))
const toggles = { wire: memory.get("wire", false), bones: memory.get("bones", true) }
function toggle(name, apply) {
  toggles[name] = !toggles[name]
  memory.set(name, toggles[name])
  press(`t-${name}`, toggles[name])
  apply(toggles[name])
}
$("t-wire").addEventListener("click", () => toggle("wire", setWire))
$("t-bones").addEventListener("click", () => toggle("bones", setBones))
$("t-follow").addEventListener("click", () => {
  if (!following()) select(null, { frame: false })
  setFollow(!following())
})
bus.on("follow", (on) => press("t-follow", on))
press("t-wire", toggles.wire)
press("t-bones", toggles.bones)
if (toggles.wire) setWire(true)
if (!toggles.bones) setBones(false)
bus.on("scene", () => {
  $("t-bones").hidden = ![...objects.values()].some((e) => e.rec.kind === "rig")
  $("v-camera").hidden = !objects.get(session.camera)?.rec.camera
})

// ------------------------------------------------------------------ paneles
const PANELS = ["pieces", "activity", "render"]
const narrow = matchMedia("(max-width: 900px)")
const shown = memory.get("panels", { pieces: true, activity: true, render: true })
if (narrow.matches) for (const p of PANELS) shown[p] = false
function arrange() {
  for (const p of PANELS) {
    $(p).classList.toggle("is-shut", !shown[p])
    $(p).inert = !shown[p]
    press(`show-${p}`, shown[p])
  }
  room()
}
for (const p of PANELS) $(`show-${p}`).addEventListener("click", () => {
  const on = !shown[p]
  // En una pantalla estrecha solo cabe uno
  if (narrow.matches && on) for (const q of PANELS) shown[q] = false
  shown[p] = on
  if (!narrow.matches) memory.set("panels", shown)
  arrange()
})
/** Plegar: el panel se queda en su título. */
const folded = memory.get("folded", {})
for (const b of document.querySelectorAll("[data-foldable]")) {
  const name = b.dataset.foldable, set = (on) => {
    b.setAttribute("aria-expanded", String(!on))
    $(name).classList.toggle("is-folded", on)
  }
  set(!!folded[name])
  b.addEventListener("click", () => {
    folded[name] = !folded[name]
    memory.set("folded", folded)
    set(folded[name])
    room()
  })
}
function hideAll(on = !document.body.classList.contains("is-clean")) {
  document.body.classList.toggle("is-clean", on)
  $("hud").inert = on
  room()
}
$("hide-all").addEventListener("click", () => hideAll(true))
$("show-all").addEventListener("click", () => hideAll(false))

/** El hueco que dejan los paneles, para centrar en él el modelo. */
function room() {
  const W = innerWidth, H = innerHeight
  if (document.body.classList.contains("is-clean")) return setFree(0, 0, W, H)
  const rect = (id) => $(id).getBoundingClientRect()
  if (document.body.classList.contains("is-empty")) return setFree(0, rect("brand").bottom, W, H - rect("brand").bottom)
  if (narrow.matches) {
    // En vertical, lo que queda entre los mandos de arriba y lo primero que haya abierto por debajo
    const top = rect("views").bottom, below = ["agents", ...PANELS, "rail", "timeline"].map(rect).filter((r) => r.height).map((r) => r.top)
    return setFree(0, top, W, Math.min(...below) - top)
  }
  const left = shown.pieces && !folded.pieces ? 16 + $("pieces").offsetWidth : rect("rail").right, right = shown.activity || shown.render || $("agents").children.length ? W - rect("side").left : 16
  const top = rect("views").bottom + 8, bottom = rect("timeline").top - ($("motion").hidden ? 8 : 60)
  setFree(left, top, W - left - right, bottom - top)
}
bus.on("resize", room)
bus.on("scene", () => requestAnimationFrame(room))
narrow.addEventListener("change", arrange)
arrange()

// ------------------------------------------------------------------ elegir una pieza pulsándola
const canvas = $("canvas")
let down = null
canvas.addEventListener("pointerdown", (e) => (down = e.button === 0 ? [e.clientX, e.clientY, performance.now()] : null))
canvas.addEventListener("pointerup", (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || performance.now() - down[2] > 450) return
  const id = pieceAt(e.clientX, e.clientY, camera, canvas.clientWidth, canvas.clientHeight)
  // Pulsar enseña la ficha y las medidas; dos veces, además, acerca la cámara
  select(id, { frame: false })
})
// Al parar el ratón sobre una pieza, se marca su contorno
let still = 0
canvas.addEventListener("pointermove", (e) => {
  clearTimeout(still)
  if (e.buttons || e.pointerType !== "mouse") return
  still = setTimeout(() => {
    const id = pieceAt(e.clientX, e.clientY, camera, canvas.clientWidth, canvas.clientHeight)
    hover(id)
    canvas.classList.toggle("is-over", !!id)
  }, 40)
})
canvas.addEventListener("pointerleave", () => {
  clearTimeout(still)
  hover(null)
})
canvas.addEventListener("dblclick", () => selection.id && select(selection.id))

// ------------------------------------------------------------------ avisos y teclado
let gone = 0
bus.on("trouble", (message) => {
  const el = $("notice")
  el.textContent = message
  el.classList.add("is-on")
  clearTimeout(gone)
  gone = setTimeout(() => el.classList.remove("is-on"), 6000)
})
const VIEWS = ["persp", "front", "right", "top", "camera"]
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || $("gallery").open || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
  const k = e.key.toLowerCase(), at = Number(k) - 1
  if (VIEWS[at]) goTo(VIEWS[at])
  else if (k === "m") $("t-wire").click()
  else if (k === "s") $("t-follow").click()
  else if (k === "h") hideAll()
  else if (k === " " && !/^(BUTTON|A)$/.test(e.target.tagName)) play()
  else if (k === "p" && filmState().length) playFilm()
  else if (k === "arrowleft" && session.mode !== "project") showStep(session.index - 1)
  else if (k === "arrowright" && session.mode === "replay") showStep(session.index + 1)
  else if (k === "escape") {
    if (selection.id) select(null)
    else if (document.body.classList.contains("is-clean")) hideAll(false)
    else if (session.mode !== "live" && !document.querySelector(":popover-open")) goLive()
    else return
  } else return
  e.preventDefault()
})

setTimeout(() => $("hint").classList.add("is-gone"), 12000)
loadShelf()
connect()
