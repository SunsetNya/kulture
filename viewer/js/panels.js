// Los paneles de datos: piezas, IAs, actividad y cifras. Todo sale de lo que manda el motor.

import { $, batched, bus, called, clock, count, dec, dims, esc, icon, matches, num, rewrite } from "./dom.js"
import { agents, badge, holder, isAgent, shapeName, who, worked } from "./identity.js"
import { chosenSize, hover, select, selection } from "./marks.js"
import { materials, objects, ownBox } from "./model.js"
import { OTHER } from "./place.js"
import { session, showStep } from "./session.js"
import { cell, sceneBox, workedOn } from "./stage.js"
import { lang, say, tell } from "./words.js"

// ------------------------------------------------------------------ piezas
const open = new Map() // id (o grupo de copias) → abierto o cerrado por la persona
let filter = "", fresh = new Set(), reveal = false
const FEW = 60
/** Filas que se escriben: con miles de piezas, unas cuantas; al bajar por la lista van saliendo las demás. */
const PAGE = 150
let limit = PAGE, more = 0

const push = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]))
/** Las piezas ordenadas en árbol. Las copias con el mismo nombre (hoja, hoja.2, hoja.3…) van juntas en una fila. */
function rows() {
  const out = []
  if (filter) {
    for (const { rec } of objects.values()) if (matches(called(rec), filter)) out.push({ key: rec.id, rec, depth: 0 })
    return out
  }
  const under = new Map()
  for (const { rec } of objects.values()) push(under, rec.parent && objects.has(rec.parent) ? rec.parent : "", rec)
  const walk = (parent, depth) => {
    const list = under.get(parent) ?? [], families = new Map(), base = list.map((r) => r.id.replace(/\.\d+$/, ""))
    list.forEach((r, i) => push(families, base[i], r))
    list.forEach((r, i) => {
      const family = families.get(base[i])
      if (family.length < 5) return one(r, depth)
      if (family[0] !== r) return
      const key = `${parent}/${base[i]} ×`, shown = open.get(key) ?? family.some((x) => x.id === selection.id)
      out.push({ key, copies: family, base: base[i], depth, folds: true, open: shown })
      if (shown) for (const x of family) one(x, depth + 1)
    })
  }
  const one = (r, depth) => {
    const kids = under.get(r.id)?.length ?? 0, shown = open.get(r.id) ?? (depth < 1 && objects.size <= FEW)
    out.push({ key: r.id, rec: r, depth, folds: kids > 0, open: shown })
    if (kids && shown) walk(r.id, depth + 1)
  }
  walk("", 0)
  return out
}

const KIND = { mesh: "pieza", empty: "grupo", light: "luz", camera: "cámara", rig: "esqueleto", volume: "volumen", curve: "curva" }
/** Los valores de un componente: alto 1,1 · patas 4. */
const knobs = (args) => Object.entries(args).slice(0, 12).map(([k, v]) => `${esc(k)} <b>${typeof v === "number" ? v.toLocaleString(lang, { maximumFractionDigits: 4 }) : typeof v === "boolean" ? say(v ? "sí" : "no") : typeof v === "string" ? (/^#[0-9a-f]{6}$/i.test(v) ? `<i class="dot" style="background:${v}"></i>` : esc(v.slice(0, 24))) : "…"}</b>`).join(" · ")
/** Lo que mide una curva y si se cierra. */
const longOf = ({ points: P, closed }) => tell`mide ${dec(P.reduce((s, p, i) => s + (i || closed ? Math.hypot(...p.map((v, k) => v - P.at(i - 1)[k])) : 0), 0))} m` + (closed ? say(" y se cierra") : "")
const drawTree = batched(() => {
  const tree = $("tree"), list = rows()
  $("find").hidden = objects.size < 25 && !filter
  if (reveal) limit = Math.max(limit, list.findIndex((r) => r.rec?.id === selection.id) + 20)
  more = Math.max(0, list.length - limit)
  rewrite(tree, list.length
    ? list.slice(0, limit).map(({ key, rec, copies, base, depth, folds, open }) => {
        const first = rec ?? copies[0], name = called(rec ?? { id: base, name: first.name }), a = who(first.by), on = rec && selection.id === rec.id, held = holder(first.id, (id) => objects.get(id)?.rec.parent)
        return `<li class="row${on ? " is-on" : ""}${first.visible ? "" : " is-hidden"}${fresh.has(first.id) ? " is-fresh" : ""}" style="--d:${depth};--c:${a.color}">` +
          (folds ? `<button type="button" class="row__fold" data-fold="${esc(key)}" aria-expanded="${open}" aria-label="${open ? tell`Plegar ${esc(name)}` : tell`Desplegar ${esc(name)}`}">${icon("chevron")}</button>` : '<span class="row__fold"></span>') +
          `<button type="button" class="row__pick" ${rec ? `data-id="${esc(rec.id)}" aria-pressed="${on}"` : `data-fold="${esc(key)}"`} title="${esc(name)}${first.visible ? "" : say(" (no se ve)")}">` +
          `${icon(copies ? "copies" : rec.component ? "component" : rec.kind)}<span class="row__name">${esc(name)}</span>${copies ? `<span class="row__count">${num(copies.length)}</span>` : ""}${held ? `<span class="row__held${held.holds.includes(first.id) ? "" : " is-inside"}" style="--c:${held.color}" title="${tell`Reservada por ${esc(held.name)}`}">${badge(held.shape)}</span>` : ""}</button></li>`
      }).join("") + (more ? `<li class="nothing">${tell`y ${num(more)} más`}</li>` : "")
    : `<li class="nothing">${say(filter ? "Ninguna pieza se llama así." : "Todavía no hay piezas.")}</li>`)
  // Cuando la ficha de abajo ya ha cogido su sitio
  if (reveal) requestAnimationFrame(() => tree.querySelector(".is-on")?.scrollIntoView({ block: "nearest" }))
  reveal = false
  fresh = new Set()
})

const names = (rec) => [...new Set(rec.materials)].map((id) => materials.get(id)).filter((m) => m && m.id !== "default")
/** La ficha del pie: la pieza elegida o, sin ninguna, el conjunto. */
const drawCard = batched(() => {
  const card = $("piece-card"), e = selection.id && objects.get(selection.id)
  if (!objects.size) return void (card.innerHTML = "")
  if (!e) {
    const { min, max } = sceneBox
    card.innerHTML = !sceneBox.isEmpty() ? `<p>${dims([max.x - min.x, max.y - min.y, max.z - min.z])}</p><p class="soft">${tell`Cada cuadro del suelo, ${dims([cell])}`}</p>` : ""
    return
  }
  const { rec } = e, a = who(rec.by), size = chosenSize(), mats = names(rec), inside = [...objects.values()].filter((x) => x.rec.parent === rec.id).length
  const facts = [
    rec.kind === "mesh" && count(rec.faces, "cara"), inside > 0 && count(inside, "pieza dentro", "piezas dentro"),
    rec.modifiers?.length && count(rec.modifiers.length, "modificador", "modificadores"),
    ...Object.entries(rec.morphs ?? {}).filter(([, w]) => w).slice(0, 4).map(([k, w]) => tell`${esc(k)} al ${Math.round(w * 100)} %`),
    rec.kind === "volume" && (rec.volume.glow ? say("da luz") : tell`tapa el ${Math.round(rec.volume.opacity * 100)} %`),
    rec.curve && longOf(rec.curve),
    rec.kind === "rig" && count(rec.rig?.bones.length ?? 0, "hueso"), rec.kind === "camera" && (rec.camera.ortho ? tell`sin perspectiva, abarca ${dec(rec.camera.ortho)} m` : tell`objetivo de ${dec(rec.camera.lens)} mm`), !rec.visible && say("no se ve"),
  ].filter(Boolean)
  card.innerHTML =
    `<p class="card__name">${esc(called(rec))} <span class="soft">${say(rec.component ? "componente" : KIND[rec.kind] ?? "")}</span></p>` +
    (rec.component ? `<p class="knobs">${knobs(rec.component.args)}</p>` : "") +
    (size && size.some((v) => v > 0) ? `<p>${dims(size)}</p>` : "") +
    (mats.length ? `<ul class="swatches">${mats.slice(0, 4).map((m) => `<li><i style="background:${esc(rec.tints?.[rec.materials.indexOf(m.id)]?.color ?? m.color)}"></i>${esc(m.name ?? m.id)}</li>`).join("")}${mats.length > 4 ? `<li class="soft">${tell`y ${mats.length - 4} más`}</li>` : ""}</ul>` : "") +
    (facts.length ? `<p class="soft">${facts.join(", ")}</p>` : "") +
    (isAgent(a.name) && a.name !== "archivo" ? `<p class="by" style="--c:${a.color}">${badge(a.shape)}<span>${esc(a.name)}</span></p>` : "")
})

$("tree").addEventListener("click", (e) => {
  const fold = e.target.closest("[data-fold]"), pick = e.target.closest("[data-id]")
  if (fold) {
    const row = rows().find((r) => r.key === fold.dataset.fold)
    open.set(fold.dataset.fold, !row?.open)
    drawTree()
  } else if (pick) select(selection.id === pick.dataset.id ? null : pick.dataset.id)
})
$("tree").addEventListener("pointerover", (e) => hover(e.target.closest("[data-id]")?.dataset.id ?? null))
$("tree").addEventListener("pointerleave", () => hover(null))
$("tree").addEventListener("scroll", ({ target: t }) => {
  if (!more || t.scrollTop + t.clientHeight < t.scrollHeight - 400) return
  limit += PAGE
  drawTree()
}, { passive: true })
$("find").addEventListener("input", (e) => {
  filter = e.target.value.trim()
  limit = PAGE
  drawTree()
})
bus.on("select", (id) => {
  // Si estaba dentro de un grupo plegado, se abre hasta ella
  for (let r = objects.get(id)?.rec; r?.parent; r = objects.get(r.parent)?.rec) open.set(r.parent, true)
  reveal = !!id
  drawTree()
  drawCard()
})
bus.on("scene", (ids) => {
  if (ids) for (const id of ids) fresh.add(id)
  drawTree()
  drawCard()
})

// ------------------------------------------------------------------ las IAs
const BARS = 12, SPAN = 10 * 60e3
/** Cuánto ha trabajado en los últimos diez minutos, en barritas. */
function pulse(a) {
  const now = Date.now(), bars = new Array(BARS).fill(0)
  a.pulse = a.pulse.filter(({ time }) => now - time < SPAN)
  for (const { time, n } of a.pulse) bars[Math.min(BARS - 1, Math.floor(((SPAN - (now - time)) / SPAN) * BARS))] += n
  const top = Math.max(1, ...bars)
  return `<svg class="pulse" viewBox="0 0 ${BARS * 4 - 1} 16" aria-hidden="true">${bars.map((n, i) => `<rect x="${i * 4}" y="${(16 - Math.max(2, (n / top) * 16)).toFixed(1)}" width="3" height="${Math.max(2, (n / top) * 16).toFixed(1)}" rx="1.5"${n ? "" : ' opacity=".28"'}/>`).join("")}</svg>`
}
const drawAgents = batched(() => {
  // Las que están conectadas, aunque aún no hayan tocado nada
  const list = [...agents.values()].filter((a) => a.here || a.current || a.holds.length)
  // Con una escena delante no sale la bienvenida: el modo de conectar una IA va donde irían ellas
  if (!list.length && session.loaded && session.online && !OTHER) return rewrite($("agents"), `<li><button type="button" class="agent glass is-join" data-join title="${say("Copiar para pegárselo a tu IA")}">${icon("copies")}<span class="agent__who"><b>${say("Conecta tu IA")}</b><span role="status">${say("Copiar la frase")}</span></span></button></li>`)
  rewrite($("agents"), list.sort((a, b) => b.ops - a.ops).slice(0, 5).map((a) =>
    `<li><button type="button" class="agent glass${a.current ? " is-busy" : ""}" style="--c:${a.color}" data-agent="${esc(a.name)}" title="${tell`Ir a donde trabaja ${esc(a.name)}`}">${badge(a.shape, "agent__shape")}` +
    `<span class="agent__who"><b>${esc(a.name)}</b><span>${esc(a.current ? say(a.current) : a.holds.length ? tell`Reserva ${a.holds.join(", ")}` : say(session.online ? "Conectada" : "En pausa"))}</span></span>` +
    `<span class="agent__ops" aria-label="${count(a.ops, "operación", "operaciones")}, ${tell`figura: ${shapeName(a.shape)}`}">${a.ops || a.pulse.length ? pulse(a) : ""}${a.ops ? num(a.ops) : ""}</span></button></li>`,
  ).join("") + (list.length > 5 ? `<li class="more">${tell`y ${list.length - 5} más`}</li>` : ""))
})
$("agents").addEventListener("click", (e) => {
  const a = agents.get(e.target.closest("[data-agent]")?.dataset.agent)
  const mine = a && [...objects.values()].filter((e) => e.rec.by === a.name && e.rec.visible && e.mesh).map(ownBox)
  if (mine?.length) workedOn(mine)
})
bus.on("agents", drawAgents)
bus.on("session", drawAgents)
bus.on("holds", () => drawTree())
bus.on("agent", drawAgents)
setInterval(drawAgents, 30e3)

// ------------------------------------------------------------------ actividad
const MAX = 250, running = new Map() // IA → fila de lo que está haciendo ahora
const feed = $("feed")
new MutationObserver(() => bus.emit("content", { panel: "activity", some: !!feed.children.length })).observe(feed, { childList: true })
function add(cls, html, data = {}) {
  feed.querySelector(".nothing")?.remove()
  const li = document.createElement("li")
  li.className = `event ${cls}`
  li.innerHTML = html
  Object.assign(li.dataset, data)
  feed.append(li)
  while (feed.children.length > MAX) feed.firstElementChild.remove()
  toEnd()
  return li
}
// La lista sigue lo último, también si cambia de tamaño, hasta que la persona sube a leer algo de antes
let atEnd = true
const toEnd = () => atEnd && (feed.scrollTop = feed.scrollHeight)
feed.addEventListener("scroll", () => (atEnd = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 30), { passive: true })
new ResizeObserver(toEnd).observe(feed)
const line = (a, title, detail, time, tag = "div", more = detail) =>
  `<${tag} class="event__in"${tag === "button" ? ' type="button"' : ""} style="--c:${a.color}" title="${esc([a.name, title, more].filter(Boolean).join(": "))}">` +
  `<time>${clock(time)}</time>${badge(a.shape)}<span class="event__text">${isAgent(a.name) ? `<span class="sr">${esc(a.name)}: </span>` : ""}<b>${esc(title)}</b>${detail ? ` ${esc(detail)}` : ""}</span></${tag}>`
function pieces(ids, n = ids.length) {
  const names = ids.slice(0, 2).map((id) => (objects.has(id) ? called(objects.get(id).rec) : id))
  return n > 2 ? tell`${names.join(", ")} y ${n - 2} más` : names.join(", ")
}

function note(e) {
  const a = who(e.agent), time = e.time ?? Date.now()
  if (e.type === "op") {
    // Mientras trabaja, una sola fila que cambia; al terminar el paso, se queda con su nombre
    const li = running.get(a.name), html = line(a, e.label, pieces((e.objects ?? []).map((o) => o.id)), time)
    if (li?.isConnected) li.innerHTML = html
    else running.set(a.name, add("is-running", html))
  } else if (e.type === "commit") {
    running.get(a.name)?.remove()
    running.delete(a.name)
    add("event--step", line(a, say(e.label), e.touched ? pieces(e.pieces, e.touched) : e.ops > 1 ? count(e.ops, "operación", "operaciones") : "", time, "button"), { seq: e.seq, doc: e.doc })
  } else if (e.type === "error") {
    running.get(a.name)?.remove()
    running.delete(a.name)
    // Lo corrige ella: basta con que conste, una vez por racha. El porqué, al pasar por encima
    const before = feed.lastElementChild
    if (before?.matches(".event--error") && before.dataset.by === a.name) before.remove()
    add("event--error", line(a, say("No ha salido"), "", time, "div", e.message), { by: a.name })
  } else if (e.type === "look") add("event--note", line(a, say("Mira cómo va"), e.what ?? "", time))
  else if (e.type === "history" || e.type === "file") {
    // Lanzarlo y guardarlo es lo mismo contado dos veces: queda lo segundo
    if (e.kind === "render") [...feed.querySelectorAll("[data-waits]")].findLast((li) => li.dataset.by === a.name)?.remove()
    add("event--note", line(a, say(String(e.label).replace(/ ([A-Z]:)?[\\/][^ ]*[\\/]([^\\/ ]+)$/, " $2")), "", time))
  }
  else if (e.type === "render" && e.status === "running" && !e.samples) add("event--note", line(a, say(e.video ? "Empieza a rodar un vídeo" : "Lanza un render"), "", time), { by: a.name, waits: 1 })
}
for (const type of ["op", "commit", "error", "look", "history", "file", "render"]) bus.on(type, note)
bus.on("past", (list) => {
  feed.innerHTML = ""
  running.clear()
  for (const e of list) {
    worked(who(e.agent), e.type === "commit" ? e.ops : 1, e.time)
    note(e)
  }
  drawAgents()
  atEnd = true
  toEnd()
})
feed.addEventListener("click", (e) => {
  const row = e.target.closest(".event--step")?.dataset
  if (!row) return
  const at = Number(row.doc) === session.doc ? session.history.findIndex((h) => h.seq === Number(row.seq)) : -1
  if (at >= 0) showStep(at)
  else bus.emit("trouble", say("Ese paso es de otro documento o se deshizo."))
})
bus.on("session", () => {
  const seq = session.mode === "replay" ? String(session.history[session.index]?.seq) : ""
  for (const li of feed.querySelectorAll(".event--step")) li.classList.toggle("is-on", li.dataset.seq === seq && Number(li.dataset.doc) === session.doc)
})

// ------------------------------------------------------------------ cifras
const drawStats = batched(() => {
  let faces = 0, n = 0
  for (const { rec } of objects.values()) {
    if (rec.kind === "mesh") n++
    if (rec.visible) faces += rec.faces
  }
  $("stats").innerHTML = [[n, "pieza"], [faces, "cara"], ...(session.mode === "project" ? [] : [[session.ops, "operación", "operaciones"]])].map(([v, one, many]) => `<span><b>${num(v)}</b> ${say(v === 1 ? one : (many ?? `${one}s`))}</span>`).join("")
})
bus.on("scene", drawStats)
bus.on("session", drawStats)
