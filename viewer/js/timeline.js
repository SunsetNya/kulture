// La línea de tiempo: una marca por paso, del color de quien lo hizo y más alta cuanto más trabajo llevó. Al pasar por
// encima se ve qué paso es y, si estaba el visor abierto, cómo iba la pieza.

import { $, batched, bus, clock, count, esc, icon } from "./dom.js"
import { badge, isAgent, who } from "./identity.js"
import { goLive, play, session, showStep } from "./session.js"
import { snapshot } from "./stage.js"
import { say, tell } from "./words.js"

const track = $("track"), ticks = $("ticks"), scrub = $("scrub"), peek = $("peek")
const shots = new Map() // seq → foto pequeña de ese paso
let hover = -1

/** Separación entre marcas: las que quepan, sin separarlas tanto que parezcan sueltas. */
const pitch = () => Math.min(13, ticks.clientWidth / Math.max(1, session.history.length))

const draw = batched(() => {
  const n = session.history.length, w = ticks.clientWidth, h = ticks.clientHeight, k = Math.min(2, devicePixelRatio), g = ticks.getContext("2d"), p = pitch()
  if (!w) return
  if (ticks.width !== Math.round(w * k) || ticks.height !== Math.round(h * k)) {
    ticks.width = Math.round(w * k)
    ticks.height = Math.round(h * k)
  }
  g.setTransform(k, 0, 0, k, 0, 0)
  g.clearRect(0, 0, w, h)
  const wide = Math.max(1, Math.min(4, p * 0.36)), mid = h / 2
  const bar = (x, tall, width, color, alpha) => {
    g.globalAlpha = alpha
    g.fillStyle = color
    g.beginPath()
    g.roundRect(x - width / 2, mid - tall / 2, width, tall, width / 2)
    g.fill()
  }
  // Lo que queda de barra se insinúa: ahí irán los pasos que faltan
  for (let i = n; p >= 13 && (i + 0.5) * p < w; i++) bar((i + 0.5) * p, 8, wide, "#ffffff", 0.09)
  // Con más pasos que píxeles, uno de cada tantos
  const every = Math.max(1, Math.ceil(2 / p))
  for (let i = 0; i < n; i += every) {
    const s = session.history[i], tall = 9 + Math.min(13, Math.log2(1 + (s.ops ?? 0)) * 2.6)
    bar((i + 0.5) * p, tall + (i === hover ? 5 : 0), wide, isAgent(s.agent) ? who(s.agent).color : "#cfc6ea", i === hover ? 1 : i <= session.index ? 0.95 : 0.3)
  }
  if (n && session.mode !== "project") bar((session.index + 0.5) * p, 32, 4, "#ffffff", 1)
  g.globalAlpha = 1
})

const text = batched(() => {
  const { history, index, mode, playing } = session, s = history[index], project = mode === "project"
  scrub.max = String(Math.max(0, history.length - 1))
  scrub.value = String(index)
  scrub.disabled = project
  scrub.setAttribute("aria-valuetext", s ? tell`Paso ${index + 1} de ${history.length}: ${say(s.label)}` : "")
  $("step-at").textContent = project ? say("Proyecto guardado") : tell`Paso ${index + 1} de ${Math.max(1, history.length)}`
  $("step-label").textContent = project ? session.project.name : say(s?.label ?? "Documento nuevo")
  $("timeline").dataset.mode = mode
  $("play").innerHTML = icon(playing ? "pause" : "play")
  $("play").disabled = project || history.length < 2
  $("play").setAttribute("aria-label", say(playing ? "Parar la repetición" : "Ver todo el proceso desde el principio"))
  const live = $("to-live")
  live.disabled = mode === "live"
  live.classList.toggle("is-off", !session.online)
  live.querySelector("span").textContent = say(!session.online ? "Sin conexión" : mode === "live" ? "En directo" : "Volver al directo")
  draw()
})
let doc = 0
bus.on("session", () => {
  // Los pasos se numeran desde 1 en cada documento: las fotos del anterior no valen
  if (doc !== session.doc) {
    for (const url of shots.values()) URL.revokeObjectURL(url)
    shots.clear()
    doc = session.doc
  }
  text()
})
bus.on("agent", draw)
new ResizeObserver(draw).observe(ticks)

// ------------------------------------------------------------------ mirar un paso al pasar por encima
const at = (e) => {
  const i = Math.floor((e.clientX - ticks.getBoundingClientRect().left) / pitch())
  return i >= 0 && i < session.history.length ? i : -1
}
function show(i) {
  if (i === hover) return
  hover = i
  draw()
  const s = session.history[i]
  peek.classList.toggle("is-on", !!s && session.mode !== "project")
  if (!s) return
  const a = who(s.agent), shot = shots.get(s.seq)
  peek.style.setProperty("--c", a.color)
  peek.innerHTML = (shot ? `<img src="${shot}" alt="" width="208" height="130">` : "") +
    `<b>${esc(say(s.label))}</b><span class="by">${isAgent(s.agent) ? `${badge(a.shape)}${esc(s.agent)}` : "Kulture"}<time>${clock(s.time)}</time></span>` + (s.ops > 1 ? `<span class="soft">${count(s.ops, "operación", "operaciones")}</span>` : "")
  const x = (i + 0.5) * pitch(), half = peek.offsetWidth / 2, left = track.getBoundingClientRect().left
  peek.style.left = `${Math.max(half - left + 12, Math.min(innerWidth - left - half - 12, x))}px`
}
let dragging = false
ticks.addEventListener("pointerdown", (e) => {
  if (session.mode === "project") return
  const i = at(e)
  if (i < 0) return
  dragging = true
  ticks.setPointerCapture(e.pointerId)
  showStep(i)
  show(i)
})
ticks.addEventListener("pointermove", (e) => {
  const x = dragging ? Math.max(0, Math.min(session.history.length - 1, Math.floor((e.clientX - ticks.getBoundingClientRect().left) / pitch()))) : at(e)
  show(x)
  if (dragging && x !== session.index) showStep(x)
})
for (const type of ["pointerup", "pointercancel"]) ticks.addEventListener(type, () => (dragging = false))
ticks.addEventListener("pointerleave", () => !dragging && show(-1))
scrub.addEventListener("input", () => showStep(Number(scrub.value)))

$("play").addEventListener("click", play)
$("to-live").addEventListener("click", goLive)

// ------------------------------------------------------------------ una foto de cada paso, para la vista previa
let photo = 0
async function shoot(seq) {
  if (document.hidden || shots.has(seq)) return
  const url = await snapshot(416, 260)
  if (!url) return
  shots.set(seq, url)
  if (shots.size > 300) {
    const [first, old] = shots.entries().next().value
    URL.revokeObjectURL(old)
    shots.delete(first)
  }
}
bus.on("commit", (e) => {
  if (session.mode !== "live") return
  // Cuando la cámara ya ha llegado. Si entra otro paso enseguida, la foto es del último
  clearTimeout(photo)
  photo = setTimeout(() => session.mode === "live" && shoot(e.seq), 450)
})
bus.on("step", (i) => {
  const s = session.history[i]
  if (s) setTimeout(() => session.mode === "replay" && session.index === i && shoot(s.seq), 160)
})
