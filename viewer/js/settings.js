// El panel de ajustes: con qué IAs está conectado Kulture, qué versión es y si se actualiza solo.

import { $, bus, esc, rewrite, when } from "./dom.js"
import { session } from "./session.js"
import { lang, say, tell } from "./words.js"

const pop = $("settings"), button = $("open-settings")
let app = null, agents = null, timer = 0, busy = false

async function ask(body) {
  const r = await (await fetch("/api/app", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})).json()
  if (!r.ok) throw new Error(r.error?.message ?? say("Kulture no ha contestado"))
  return r
}
const notes = (next) => (lang === "en" && next.notesEn) || next.notes
const size = (b) => `${(b / 1e6).toLocaleString(lang, { maximumFractionDigits: 0 })} MB`

function told() {
  const { phase, next, done = 0, trouble, checked, installed } = app
  if (!installed) return say("Esta copia no la puso el instalador: se actualiza a mano.")
  if (phase === "checking") return say("Mirando si hay una nueva…")
  if (phase === "available") return trouble ? say(trouble.message) : tell`Hay una versión nueva, la ${next.version} (${size(next.size)}).`
  if (phase === "bringing") return tell`Bajando la ${next.version}: ${Math.round(done * 100)} %`
  if (phase === "ready") return tell`La ${next.version} está lista. Se pondrá sola cuando nadie esté trabajando.`
  if (phase === "restarting") return say("Cambiando de versión. Vuelve en unos segundos.")
  return trouble ? say(trouble.message) : checked ? tell`Es la última. Comprobado ${when(checked)}.` : say("Aún no se ha comprobado si hay otra.")
}
function draw() {
  if (!app) return
  const { phase, next, installed } = app, waiting = ["available", "bringing", "ready"].includes(phase)
  button.hidden = false
  button.classList.toggle("is-new", phase === "available" || phase === "ready")
  $("app-version").textContent = app.version
  $("app-state").textContent = told()
  $("app-folder").textContent = app.folder
  $("app-notes").hidden = !waiting || !notes(next).length
  rewrite($("app-notes"), waiting ? notes(next).map((n) => `<li>${esc(n)}</li>`).join("") : "")
  $("app-bar").hidden = phase !== "bringing"
  $("app-bar").firstElementChild.style.transform = `scaleX(${app.done ?? 0})`
  const go = $("app-go")
  go.hidden = !installed || phase === "bringing" || phase === "restarting"
  go.disabled = busy || phase === "checking"
  go.textContent = say(phase === "ready" ? "Ponerla ahora" : phase === "available" ? "Actualizar ahora" : "Buscar una versión nueva")
  $("app-auto").hidden = !installed
  $("app-tongue").value = app.language
  $("app-auto-on").checked = app.auto
  if (!agents) return
  rewrite($("ai-list"), agents.length ? agents.map((a) =>
    `<li class="ai"><span>${esc(say(a.name))}</span>${a.state === "connected" ? `<span class="ai__on">${say("Conectada")}</span>` : `<button type="button" data-id="${a.id}">${say(a.state === "old" ? "Volver a conectar" : "Conectar")}</button>`}` +
    `${a.trouble ? `<small>${esc(say(a.trouble))}</small>` : a.fresh ? `<small>${esc(say(a.reload))}</small>` : ""}</li>`).join("") : `<li class="nothing">${say("No se ha encontrado ningún programa de IA en este equipo.")}</li>`)
}

/** Cómo va. Mientras pasa algo, seguido; si no, de vez en cuando, para que el punto verde salga solo. */
async function look() {
  clearTimeout(timer)
  try {
    const now = await ask(), other = app && app.version !== now.version
    // El motor es otro: esta página también tiene que ser la suya
    if (other) return location.reload()
    app = now
    draw()
  } catch {
    // Cambiando de versión, o una copia sin ajustes
  }
  timer = setTimeout(look, app && ["checking", "bringing", "restarting"].includes(app.phase) ? 700 : pop.matches(":popover-open") ? 5000 : 60_000)
}
async function order(body) {
  busy = true
  draw()
  try {
    app = await ask(body)
  } catch (e) {
    bus.emit("trouble", say(e.message))
  }
  busy = false
  draw()
  void look()
}

pop.addEventListener("toggle", async (e) => {
  button.setAttribute("aria-expanded", String(e.newState === "open"))
  if (e.newState !== "open") return
  void look()
  try {
    ({ agents } = await ask({ action: "agents" }))
    draw()
  } catch (error) {
    bus.emit("trouble", say(error.message))
  }
})
$("app-go").addEventListener("click", () => order({ action: ["ready", "available"].includes(app.phase) ? "update" : "check" }))
$("app-tongue").addEventListener("change", async (e) => {
  await order({ action: "language", language: e.target.value })
  // La página se vuelve a pedir ya en el otro idioma
  location.reload()
})
$("app-auto-on").addEventListener("change", (e) => order({ action: "auto", on: e.target.checked }))
$("ai-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-id]")
  if (!b) return
  b.disabled = true
  try {
    const { agents: [now] } = await ask({ action: "connect", agents: [b.dataset.id] })
    agents = agents.map((a) => (a.id === now.id ? { ...now, fresh: true } : a))
  } catch (error) {
    bus.emit("trouble", say(error.message))
  }
  draw()
})
$("ai-other").addEventListener("click", async () => {
  const label = $("ai-other").querySelector("span")
  try {
    const { other } = await ask({ action: "agents" })
    await navigator.clipboard.writeText(JSON.stringify(other, null, 2))
    label.textContent = say("Copiado")
  } catch {
    label.textContent = say("No se pudo copiar")
  }
  setTimeout(() => (label.textContent = say("Copiar los datos para otra IA")), 2200)
})
// Al volver la conexión puede ser ya otra versión
let online = false
bus.on("session", () => {
  if (session.online && !online) void look()
  online = session.online
})
void look()
