// El panel de ajustes: con qué IAs está conectado Kulture, qué versión es y si se actualiza solo.

import { $, bus, esc, rewrite, when } from "./dom.js"
import { session } from "./session.js"

const pop = $("settings"), button = $("open-settings")
let app = null, agents = null, timer = 0, busy = false

async function ask(body) {
  const r = await (await fetch("/api/app", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})).json()
  if (!r.ok) throw new Error(r.error?.message ?? "Kulture no ha contestado")
  return r
}
const size = (b) => `${(b / 1e6).toLocaleString("es", { maximumFractionDigits: 0 })} MB`

function say() {
  const { phase, next, done = 0, trouble, checked, installed } = app
  if (!installed) return "Esta copia no la puso el instalador: se actualiza a mano."
  if (phase === "checking") return "Mirando si hay una nueva…"
  if (phase === "available") return trouble ? trouble.message : `Hay una versión nueva, la ${next.version} (${size(next.size)}).`
  if (phase === "bringing") return `Bajando la ${next.version}: ${Math.round(done * 100)} %`
  if (phase === "ready") return `La ${next.version} está lista. Se pondrá sola cuando nadie esté trabajando.`
  if (phase === "restarting") return "Cambiando de versión. Vuelve en unos segundos."
  return trouble ? trouble.message : checked ? `Es la última. Comprobado ${when(checked)}.` : "Aún no se ha comprobado si hay otra."
}
function draw() {
  if (!app) return
  const { phase, next, installed } = app, waiting = ["available", "bringing", "ready"].includes(phase)
  button.hidden = false
  button.classList.toggle("is-new", phase === "available" || phase === "ready")
  $("app-version").textContent = app.version
  $("app-state").textContent = say()
  $("app-folder").textContent = app.folder
  $("app-notes").hidden = !waiting || !next.notes.length
  rewrite($("app-notes"), waiting ? next.notes.map((n) => `<li>${esc(n)}</li>`).join("") : "")
  $("app-bar").hidden = phase !== "bringing"
  $("app-bar").firstElementChild.style.transform = `scaleX(${app.done ?? 0})`
  const go = $("app-go")
  go.hidden = !installed || phase === "bringing" || phase === "restarting"
  go.disabled = busy || phase === "checking"
  go.textContent = phase === "ready" ? "Ponerla ahora" : phase === "available" ? "Actualizar ahora" : "Buscar una versión nueva"
  $("app-auto").hidden = !installed
  $("app-auto-on").checked = app.auto
  if (!agents) return
  rewrite($("ai-list"), agents.length ? agents.map((a) =>
    `<li class="ai"><span>${esc(a.name)}</span>${a.state === "connected" ? '<span class="ai__on">Conectada</span>' : `<button type="button" data-id="${a.id}">${a.state === "old" ? "Volver a conectar" : "Conectar"}</button>`}` +
    `${a.trouble ? `<small>${esc(a.trouble)}</small>` : a.fresh ? `<small>${esc(a.reload)}</small>` : ""}</li>`).join("") : '<li class="nothing">No se ha encontrado ningún programa de IA en este equipo.</li>')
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
    bus.emit("trouble", e.message)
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
    bus.emit("trouble", error.message)
  }
})
$("app-go").addEventListener("click", () => order({ action: ["ready", "available"].includes(app.phase) ? "update" : "check" }))
$("app-auto-on").addEventListener("change", (e) => order({ action: "auto", on: e.target.checked }))
$("ai-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-id]")
  if (!b) return
  b.disabled = true
  try {
    const { agents: [now] } = await ask({ action: "connect", agents: [b.dataset.id] })
    agents = agents.map((a) => (a.id === now.id ? { ...now, fresh: true } : a))
  } catch (error) {
    bus.emit("trouble", error.message)
  }
  draw()
})
$("ai-other").addEventListener("click", async () => {
  const told = $("ai-other").querySelector("span")
  try {
    const { other } = await ask({ action: "agents" })
    await navigator.clipboard.writeText(JSON.stringify(other, null, 2))
    told.textContent = "Copiado"
  } catch {
    told.textContent = "No se pudo copiar"
  }
  setTimeout(() => (told.textContent = "Copiar los datos para otra IA"), 2200)
})
// Al volver la conexión puede ser ya otra versión
let online = false
bus.on("session", () => {
  if (session.online && !online) void look()
  online = session.online
})
void look()
