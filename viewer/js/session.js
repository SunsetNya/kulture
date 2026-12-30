// La conexión con el motor. Escucha lo que hacen las IAs (SSE) y decide qué se ve: el directo, un paso anterior o un
// proyecto guardado. Nada de lo que se hace aquí cambia el documento: mirar no molesta a quien trabaja.

import { Vector3 } from "three"
import { bus, calm } from "./dom.js"
import { agents, forget, isAgent, meet, who, worked } from "./identity.js"
import { flash, hideCursors, pointAt, select } from "./marks.js"
import { applyRecord, applyScene, arrivals, boxOf, dressUp, materials, measure, objects, prefetch, removeObject, repaint, view } from "./model.js"
import { filmScene } from "./film.js"
import { renderClips, stopIfTouched, stopMotion } from "./motion.js"
import { lookThrough, newSubject, sceneBox, stir, workedOn, world } from "./stage.js"
import { say, tell } from "./words.js"
import { OTHER, at } from "./place.js"

export const session = {
  /** live: el directo · replay: un paso anterior · project: un proyecto guardado */
  mode: "live",
  online: false,
  busy: false,
  /** Se está abriendo un proyecto guardado. */
  opening: false,
  /** Las formas del directo tardan en llegar. */
  loading: false,
  loaded: false,
  /** El motor y el documento que se siguen: con el mismo nombre pueden ser otros. */
  engine: 0,
  doc: 0,
  name: "",
  dirty: false,
  /** Alguna IA ha hecho algo hace poco. */
  /** Operaciones que lleva el documento. */
  ops: 0,
  /** Pasos del documento: { seq, label, agent, time, ops, current } */
  history: [],
  /** El paso que se está viendo. */
  index: 0,
  playing: false,
  /** El proyecto guardado que se mira: { file, name } */
  project: null,
  camera: null,
  aspect: 4 / 3,
}

const json = async (url) => {
  const r = await (await fetch(at(url))).json()
  if (r?.ok === false) throw new Error([r.error?.message, r.error?.hint].filter(Boolean).join(" "))
  return r
}

// ------------------------------------------------------------------ poner una escena entera
let turn = 0
function uncover() {
  if (world.visible) return
  world.visible = true
  stir()
}
/** Lleva a la pantalla un estado del motor. Si mientras tanto se pide otro, este se abandona. `cut`: es otro modelo, no el mismo cambiado. */
async function show(state, mine, cut = false) {
  if (mine !== turn) return null
  stopMotion()
  // Otro modelo no se ve aparecer pieza a pieza: sale entero y encuadrado
  if (cut) {
    world.visible = false
    sceneBox.makeEmpty()
  }
  session.camera = state.scene?.camera ?? state.objects.find((o) => o.kind === "camera")?.id ?? null
  session.aspect = state.scene?.aspect ?? 4 / 3
  let inside = false
  const frame = () => {
    newSubject()
    // En una habitación, la cámara de la escena está dentro: desde fuera solo se verían el techo y las paredes
    const eye = objects.get(session.camera)?.rec
    inside = !!eye?.camera && sceneBox.containsPoint(new Vector3(...eye.matrix.slice(12, 15)))
    if (inside) lookThrough(eye, session.aspect)
    uncover()
  }
  const all = applyScene(state), of = session.project ? `file=${encodeURIComponent(session.project.file)}` : `seq=${state.seq}&doc=${session.doc}`
  // …salvo que sea enorme: con casi todas las piezas puestas ya se ve qué es, y lo que pesa entra después
  let early = null
  if (state.bare) {
    const most = await Promise.race([all.then(() => false), mostHere()])
    if (mine !== turn) return null
    if (most && cut) {
      measure()
      frame()
      early = sceneBox.clone()
    }
  }
  const moved = await all
  if (mine !== turn) return null
  // Si lo último en llegar se sale de lo que se encuadró, se vuelve a encuadrar
  if (cut && !(early && (inside || early.containsBox(sceneBox)))) frame()
  uncover()
  if (state.bare) json(`/api/dress?${of}`).then((d) => mine === turn && dressUp(d.pieces)).catch((error) => console.error("No se pudieron cargar los colores:", error))
  inTime(state.length, of)
  bus.emit("scene")
  return moved
}
/** Cuando han llegado cuatro de cada cinco formas de las que se han pedido. */
const mostHere = async () => {
  const left = () => arrivals.asked - arrivals.came, all = left()
  while (left() > 0.2 * all) await new Promise((r) => setTimeout(r, 60))
  return true
}
/** Lo que dura la escena que se ve, y de dónde se pide su película. */
const inTime = (length, of) => filmScene({ length: length ?? 0, url: `/api/film?${of}`, camera: session.camera, aspect: session.aspect })

/** Apunta en qué está el motor. Devuelve si es otro que el de antes (se ha reiniciado, o es la primera vez). */
function follow(s) {
  const other = s.engine !== session.engine
  if (other || s.doc !== session.doc) steps.clear()
  if (other) forget()
  for (const a of s.agents) if (isAgent(a.name)) meet(a)
  Object.assign(session, { engine: s.engine, doc: s.doc, name: s.document, dirty: !!s.dirty, history: s.history })
  recount()
  return other
}
/** Cuenta las operaciones del documento, y cuántas son de cada IA. */
function recount() {
  session.ops = 0
  for (const a of agents.values()) a.ops = 0
  for (const h of session.history) {
    session.ops += h.ops
    if (agents.has(h.agent)) agents.get(h.agent).ops += h.ops
    if (h.current) break // lo que hay más allá está deshecho
  }
  bus.emit("agents")
}

/** De qué documento es lo que hay en pantalla. */
let shown = null
async function loadLive() {
  const mine = ++turn, s = await json("/api/state")
  if (mine !== turn) return
  const cut = s.doc !== shown, other = follow(s)
  shown = s.doc
  session.index = Math.max(0, s.history.findIndex((h) => h.current))
  view.textures = true
  // Lo que se lee sale enseguida, aunque las formas de un modelo grande tarden un poco más
  const ready = show(s, mine, cut), slow = setTimeout(() => {
    session.loading = true
    bus.emit("session")
  }, 250)
  bus.emit("session")
  bus.emit("scene")
  if (other) bus.emit("past", s.feed)
  try {
    await ready
  } finally {
    clearTimeout(slow)
    session.loading = false
  }
  if (mine !== turn) return
  session.loaded = true
  bus.emit("session")
  if (s.render) bus.emit("render", s.render)
  if (s.look) bus.emit("look", { look: s.look.id, agent: s.look.agent, doc: s.doc })
}

// ------------------------------------------------------------------ lo que llega en directo
// Los eventos llegan a ráfagas (un lote de 30 operaciones tarda milisegundos). Se reproducen con una pausa entre
// operaciones que se acorta cuando hay cola, para que el ojo pueda seguirlos sin quedarse atrás. Mientras se ve una, se
// van pidiendo las formas de las siguientes.
const queue = [], AHEAD = 4
let draining = false
async function drain() {
  if (draining) return
  draining = true
  while (queue.length) {
    const e = queue.shift()
    if (session.mode === "live") for (const next of queue.slice(0, AHEAD)) if (next.type === "op") next.objects?.forEach(prefetch)
    try {
      await handle(e)
    } catch (error) {
      console.error("No se pudo mostrar un evento:", error)
    }
    if (e.type === "op" && !document.hidden && !calm.matches) await new Promise((r) => setTimeout(r, Math.min(240, 1400 / (queue.length + 1))))
  }
  draining = false
  if (session.busy) {
    session.busy = false
    bus.emit("session")
  }
}

async function handle(e) {
  if (e.type === "agent") return void (isAgent(e.agent.name) && meet(e.agent), bus.emit("agents"), bus.emit("holds"), bus.emit("session"))
  if (e.type === "sync") {
    if (session.mode === "live") return loadLive()
    if (session.mode === "replay") return goLive()
    follow(await json("/api/state"))
    return void bus.emit("session")
  }
  if (e.type === "op") return operation(e)
  if (e.type === "commit") {
    for (const h of session.history) h.current = false
    // Tras deshacer, lo que se hace ahora sustituye a lo que había por delante
    const at = session.history.findIndex((h) => h.seq >= e.seq)
    if (at >= 0) session.history.length = at
    session.history.push({ seq: e.seq, label: e.label, agent: e.agent, time: e.time, ops: e.ops, current: true })
    session.dirty = true
    if (session.mode === "live") {
      session.index = session.history.length - 1
      inTime(e.length, `seq=${e.seq}&doc=${session.doc}`)
    }
    worked(who(e.agent), e.ops, e.time)
    recount()
    bus.emit("session")
  }
  if (e.type === "error") recount() // lo que llevaba hecho no ha valido
  if (e.type === "look" || (e.type === "render" && e.status === "running" && !e.samples)) worked(who(e.agent), 1, e.time)
  if (e.type === "look") busyWith(who(e.agent), "Mira cómo va", 2200)
  if (e.type === "render") busyWith(who(e.agent), e.status === "running" ? (e.video ? "Rueda un vídeo" : "Calcula un render") : null, 60e3)
  if (e.type === "file" && e.kind === "save") {
    session.dirty = false
    bus.emit("session")
  }
  bus.emit(e.type, e)
}

/** Lo que dice la tarjeta de una IA que está haciendo ahora, hasta que haga otra cosa o pase un rato. */
function busyWith(a, what, ms) {
  if (!a.pulse) return // no es una IA
  a.current = what
  clearTimeout(a.rest)
  if (what) a.rest = setTimeout(() => {
    a.current = null
    bus.emit("agents")
  }, ms)
  bus.emit("agents")
}

async function operation(e) {
  session.ops++
  const a = meet({ name: e.agent, color: e.color, shape: who(e.agent).shape })
  a.ops++
  busyWith(a, e.label, 2200)
  if (session.mode === "live") {
    session.busy = true
    for (const m of e.materials ?? []) if (m) materials.set(m.id, m)
    const ids = (e.objects ?? []).map((o) => o.id), gone = e.removed ?? []
    stopIfTouched([...ids, ...gone])
    for (const id of gone) removeObject(id)
    const moved = await Promise.all((e.objects ?? []).map((rec) => applyRecord(rec)))
    if (e.materials?.length) repaint()
    if (e.scene) session.camera = e.scene.camera ?? session.camera
    measure()
    renderClips()
    const touched = ids.filter((_, i) => moved[i]).slice(0, 24)
    for (const id of touched) flash(id, a.color, e.focus)
    workedOn(touched.map(boxOf))
    pointAt(a, e.focus, e.label)
    bus.emit("scene", ids)
  }
  bus.emit("op", e)
  bus.emit("session")
}

export function connect() {
  const es = new EventSource(at("/events")), arrive = async () => {
    session.online = true
    try {
      if (session.mode === "live") await loadLive()
      else {
        // Si mientras tanto se ha reiniciado, los pasos que se repasaban ya no existen
        const was = session.doc, s = await json("/api/state")
        if (follow(s)) bus.emit("past", s.feed)
        if (session.mode === "replay" && s.doc !== was) await goLive()
      }
    } catch (error) {
      console.error(error)
    }
    bus.emit("session")
  }
  const lose = () => {
    session.online = false
    bus.emit("session")
  }
  // El de otro Kulture va por el de aquí, que dice cuándo está y cuándo se ha cerrado
  if (!OTHER) es.onopen = arrive
  es.onmessage = (m) => {
    const e = JSON.parse(m.data)
    if (e.type === "back") return void arrive()
    if (e.type === "away") return lose()
    queue.push(e)
    drain()
  }
  es.onerror = lose
}

// ------------------------------------------------------------------ pasos anteriores
const steps = new Map() // seq → estado pedido (o en camino)
function step(seq) {
  if (!steps.has(seq)) {
    steps.set(seq, json(`/api/state?seq=${seq}&doc=${session.doc}`).catch((e) => (steps.delete(seq), Promise.reject(e))))
    if (steps.size > 80) steps.delete(steps.keys().next().value)
  }
  return steps.get(seq)
}

let going = null, settle = 0
/** Enseña un paso. Si se arrastra deprisa, se salta los que ya no hacen falta. */
export function showStep(index, { keep = false } = {}) {
  if (!keep) session.playing = false
  index = Math.max(0, Math.min(session.history.length - 1, index))
  if (!keep && index === session.history.length - 1 && session.history[index].current) return goLive()
  session.mode = "replay"
  session.project = null
  session.index = index
  hideCursors()
  bus.emit("session")
  going ??= (async () => {
    let shown = -1
    while (session.mode === "replay" && shown !== session.index) {
      const at = shown = session.index, h = session.history[at], mine = ++turn
      if (!h) break
      try {
        const state = await step(h.seq)
        if (mine !== turn || session.mode !== "replay") continue
        // Mientras se pasa deprisa bastan los colores; al pararse, las texturas
        view.textures = false
        clearTimeout(settle)
        settle = setTimeout(() => {
          if (session.mode !== "replay" || session.playing) return
          view.textures = true
          repaint()
        }, 500)
        const moved = await show(state, mine)
        if (moved?.length && moved.length <= 24 && at > 0) {
          const a = who(h.agent)
          for (const id of moved) flash(id, a.color, null)
          workedOn(moved.map(boxOf))
        }
        bus.emit("step", at)
      } catch (error) {
        console.error(error)
        break
      }
    }
    going = null
  })()
  return going
}

/** Repasa el proceso desde donde se está (o desde el principio, si ya se está al final). */
export async function play() {
  if (session.playing) {
    session.playing = false
    bus.emit("session")
    return
  }
  const n = session.history.length
  if (n < 2) return
  session.playing = true
  const from = session.mode === "replay" && session.index < n - 1 ? session.index : 0
  for (let i = from; i < session.history.length && session.playing; i++) {
    if (session.history[i + 1]) step(session.history[i + 1].seq).catch(() => {})
    const pause = new Promise((r) => setTimeout(r, Math.min(1100, Math.max(200, 14000 / n))))
    await showStep(i, { keep: true })
    await pause
  }
  if (session.playing) {
    session.playing = false
    await goLive()
  }
}

/** Vuelve a lo que está pasando ahora. */
export async function goLive() {
  Object.assign(session, { mode: "live", playing: false, project: null, opening: false })
  select(null)
  bus.emit("session")
  try {
    await loadLive()
  } catch (error) {
    // Sin conexión ya se dice arriba, y al volver se carga sola
    if (session.online) bus.emit("trouble", tell`No se pudo cargar el documento. ${say(error.message)}`)
  } finally {
    uncover()
  }
}

/** Abre un proyecto guardado solo para mirarlo. */
export async function openProject(file, name) {
  Object.assign(session, { mode: "project", playing: false, project: { file, name } })
  session.opening = true
  arrivals.asked = arrivals.came = 0
  hideCursors()
  shown = null
  select(null)
  bus.emit("session")
  const mine = ++turn
  try {
    const state = await json(`/api/project?file=${encodeURIComponent(file)}`)
    if (mine !== turn) return
    view.textures = true
    await show(state, mine, true)
    session.opening = false
    bus.emit("session")
  } catch (error) {
    if (mine !== turn) return
    bus.emit("trouble", tell`No se pudo abrir «${name}». ${say(error.message)}`)
    await goLive()
  }
}
