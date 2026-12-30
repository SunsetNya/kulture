// Lo que se mueve, y sus mandos: la escena entera en el tiempo (film.js) o una sola de las animaciones de un esqueleto, en el sitio.

import * as THREE from "three"
import { $, bus, dec, esc, icon } from "./dom.js"
import { filmState, playFilm, seekFilm, stopFilm } from "./film.js"
import { binary, drawBones, objects, recount } from "./model.js"
import { discard, skinned } from "./skinned.js"
import { onFrame, stir, world } from "./stage.js"
import { say } from "./words.js"

let anim = null

export function renderClips() {
  // Las que ha hecho una orden para su apaño (girarse en el sitio, estar de pie) no se ofrecen sueltas
  const rigs = [...objects.values()].filter((e) => e.rec.kind === "rig").flatMap((e) => (e.rec.rig?.clips ?? []).filter((c) => !c.spare).map((c) => ({ id: e.rec.id, c }))), film = filmState(), many = new Set(rigs.map((x) => x.id)).size > 1
  $("motion").hidden = !rigs.length && !film.length
  $("motion").classList.toggle("is-film", film.on)
  if ($("motion").hidden) return
  const chip = (attributes, running, name, time, title) => `<li><button type="button" class="clip" aria-pressed="${running}" ${attributes} title="${title}">${icon(running ? "pause" : "play")}<span>${name}</span><span class="clip__time">${time}</span></button></li>`
  $("clips").innerHTML = (film.length ? chip(`data-film="1"${film.loading ? ' aria-busy="true"' : ""}`, film.playing, say(film.loading ? "Preparando…" : "La escena"), `${dec(film.length)} s`, say("Ver moverse la escena entera (P)")) : "") +
    rigs.map(({ id, c }) => chip(`data-rig="${esc(id)}" data-clip="${esc(c.name)}"`, anim?.rigId === id && anim.clip === c.name && !anim.paused, esc(many ? `${id}: ${c.name}` : c.name), `${dec(c.duration)} s`, say(c.loop ? "Ver solo esta animación, en el sitio, en bucle" : "Ver solo esta animación, en el sitio"))).join("")
  $("clip-time").disabled = !anim && !film.on
  if (film.on) $("clip-time").max = String(film.length)
  else if (!anim) {
    $("clip-time").value = "0"
    $("clip-now").textContent = ""
  }
}
bus.on("film", renderClips)
const showTime = (t, all) => {
  $("clip-time").value = String(t)
  $("clip-now").textContent = `${dec(t)} / ${dec(all)} s`
}
bus.on("film-time", (t) => showTime(t, filmState().length))

async function playClip(rigId, clip) {
  if (anim?.rigId === rigId && anim.clip === clip) {
    // El mismo: pausa o sigue donde iba
    anim.paused = !anim.paused
    anim.start = performance.now() - anim.t * 1000
    stir()
    return renderClips()
  }
  stopFilm()
  stopClip()
  const entry = objects.get(rigId)
  if (!entry) return
  const r = await binary(`/api/clip/${encodeURIComponent(rigId)}?rev=${entry.rec.meshRev}&clip=${encodeURIComponent(clip)}&fps=30`)
  if (!r) return
  const { frames, bones, duration, loop } = r.header, faces = r.header.morphs ?? [], row = faces.reduce((n, x) => n + x.names.length, 0), mine = { rigId, clip, faces, row, weights: new Float32Array(r.buf, r.offset + frames * bones * 64, frames * row), frames, bones, duration, loop, data: new Float32Array(r.buf, r.offset, frames * bones * 16), cur: new Float32Array(bones * 16), start: 0, t: 0, paused: false, meshes: [] }
  mine.cur.set(mine.data.subarray(0, bones * 16))
  anim = mine
  const built = await Promise.all([...objects.values()].filter((e) => e.rec.skin?.rig === rigId && e.mesh).map((e) => skinned(e, mine.cur).then((m) => [e, m])))
  if (anim !== mine) return
  for (const [entry, mesh] of built) if (mesh && entry.mesh) {
    world.add(mesh)
    entry.mesh.visible = false
    if (entry.wire) entry.wire.visible = false
    mine.meshes.push({ entry, mesh })
  }
  recount()
  mine.start = performance.now()
  $("clip-time").max = String(duration)
  renderClips()
  stir()
}

/** Todo vuelve a como está en el documento. */
export function stopMotion() {
  stopFilm()
  stopClip()
}
function stopClip() {
  if (!anim) return
  for (const { entry, mesh } of anim.meshes) {
    world.remove(mesh)
    discard(mesh)
    if (entry.mesh) entry.mesh.visible = entry.rec.visible
    if (entry.wire) entry.wire.visible = true
  }
  recount()
  const rig = objects.get(anim.rigId)
  anim = null
  if (rig?.rec.rig) drawBones(rig, rig.rec.rig.bones.map((b) => b.head), rig.rec.rig.bones.map((b) => b.tail))
  $("clip-time").value = "0"
  renderClips()
  stir()
}
/** Para lo que se esté viendo si alguien ha tocado algo: la película, siempre; una animación, si era de su esqueleto o de sus mallas. */
export function stopIfTouched(ids) {
  stopFilm()
  if (anim && ids.some((id) => id === anim.rigId || anim.meshes.some((m) => m.entry.rec.id === id))) stopClip()
}

const M = new THREE.Matrix4(), V = new THREE.Vector3()
onFrame((now) => {
  if (!anim) return false
  if (!anim.paused && anim.start) anim.t = (now - anim.start) / 1000
  // Sin bucle se queda un momento en la última pose y vuelve a empezar, para poder verla varias veces
  const span = anim.loop ? anim.duration : anim.duration + 0.6, t = Math.max(0, Math.min(anim.duration, anim.paused ? anim.t : anim.t % span))
  const f = (t / anim.duration) * (anim.frames - 1), i0 = Math.min(anim.frames - 1, Math.floor(f)), i1 = Math.min(anim.frames - 1, i0 + 1), u = f - i0
  if (!anim.paused) stir()
  const stride = anim.bones * 16, d = anim.data, c = anim.cur
  for (let k = 0; k < stride; k++) c[k] = d[i0 * stride + k] * (1 - u) + d[i1 * stride + k] * u
  // Los gestos de cada cara, en el orden de sus nombres
  let at = 0
  for (const { id, names } of anim.faces) {
    const on = anim.meshes.find((m) => m.entry.rec.id === id)?.mesh.morphTargetInfluences
    names.forEach((_, k) => on && (on[k] = anim.weights[i0 * anim.row + at + k] * (1 - u) + anim.weights[i1 * anim.row + at + k] * u))
    at += names.length
  }
  // Los huesos también: la cabeza y la punta de cada uno pasan por su matriz de piel
  const rig = objects.get(anim.rigId)
  if (rig?.rec.rig && rig.bones) {
    const W = new THREE.Matrix4().fromArray(rig.rec.matrix), heads = [], tails = []
    rig.rec.rig.rest.forEach((b, i) => {
      M.fromArray(c, i * 16).premultiply(W)
      heads.push(V.fromArray(b.head).applyMatrix4(M).toArray())
      tails.push(V.fromArray(b.tail).applyMatrix4(M).toArray())
    })
    drawBones(rig, heads, tails)
  }
  showTime(t, anim.duration)
  return !anim.paused
})

$("clips").addEventListener("click", (e) => {
  const b = e.target.closest(".clip")
  if (b?.dataset.film) stopClip(), playFilm()
  else if (b) playClip(b.dataset.rig, b.dataset.clip)
})
$("clip-time").addEventListener("input", (e) => {
  if (filmState().on) return seekFilm(Number(e.target.value))
  if (!anim) return
  const was = anim.paused
  anim.paused = true
  anim.t = Number(e.target.value)
  if (!was) renderClips()
  stir()
})
