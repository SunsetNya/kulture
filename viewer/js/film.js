// La escena entera en movimiento: puertas, cámaras, personajes que andan. El motor dice dónde está cada cosa en cada fotograma
// (src/core/film.ts) y aquí se va de uno a otro. Lo que no se mueve no viene, y al parar todo vuelve a como está en el documento.

import * as THREE from "three"
import { bus } from "./dom.js"
import { binary, build, drawBones, measure, objects, recount, slotMaterials } from "./model.js"
import { discard, skinned } from "./skinned.js"
import { at } from "./place.js"
import { currentView, fitStage, lookThrough, onFrame, sceneBox, stir, wake, world } from "./stage.js"
import { say } from "./words.js"

/** Lo que se sabe de la escena que se ve: lo que dura, de dónde se pide su película y por qué cámara se mira. */
let scene = { length: 0, url: "", camera: null, aspect: 1 }
let film = null, loading = null

const changed = () => bus.emit("film")
/** Cómo va: `length` es 0 si nada se mueve. */
export const filmState = () => ({ length: scene.length, loading: !!loading, on: !!film, playing: !!film && !film.paused, t: film?.t ?? 0 })

/** Ahora se ve otra escena, o la misma con algo cambiado: la película que hubiera ya no vale. */
export function filmScene(next) {
  if (next.url !== scene.url) stopFilm()
  scene = next
  changed()
}

/** Pone la película, la para donde vaya o la sigue. */
export async function playFilm() {
  if (film) {
    film.paused = !film.paused
    film.start = performance.now() - film.t * 1000
    stir()
    return changed()
  }
  if (loading || !(scene.length > 0)) return
  const mine = (loading = {}), { url } = scene
  changed()
  let made = null
  try {
    const r = await binary(url)
    made = r && loading === mine ? await load(r) : null
  } catch (error) {
    console.error("No se pudo preparar la película:", error)
  }
  if (loading !== mine) return made && unload(made)
  loading = null
  if (!made) bus.emit("trouble", say("No se pudo preparar la escena en movimiento."))
  else {
    film = made
    // Lo que suena llega aparte: mientras se prepara, la escena ya se mueve
    if (made.sound) hear(made, url.replace("/api/film?", "/api/film-sound?"))
    film.start = performance.now()
    // Sitio para todo lo que se va a mover, no solo para como está ahora
    if (film.box) {
      sceneBox.union(new THREE.Box3(new THREE.Vector3(...film.box.min), new THREE.Vector3(...film.box.max)))
      fitStage()
    }
    recount()
    wake()
  }
  changed()
}

/** Va a un segundo y se queda ahí. */
export function seekFilm(t) {
  if (!film) return
  film.t = t
  if (!film.paused) {
    film.paused = true
    changed()
  }
  stir()
}

export function stopFilm() {
  loading = null
  if (!film) return
  const old = film
  film = null
  if (old.audio) {
    old.audio.pause()
    URL.revokeObjectURL(old.audio.src)
  }
  unload(old)
  for (const id of old.touched) {
    const e = objects.get(id)
    if (!e) continue
    if (e.mesh) {
      e.mesh.matrix.fromArray(e.rec.matrix)
      e.mesh.matrixWorldNeedsUpdate = true
      e.mesh.visible = e.rec.visible
      e.wire?.matrix.copy(e.mesh.matrix)
    }
    if (e.air) {
      e.air.mesh.userData.place(e.rec.matrix)
      e.air.mesh.visible = e.rec.visible
      e.air.mesh.userData.still()
    }
    if (e.rec.rig && e.bones) drawBones(e, e.rec.rig.bones.map((b) => b.head), e.rec.rig.bones.map((b) => b.tail))
  }
  recount()
  measure()
  changed()
  stir()
}

/** Trae la banda sonora de la película y la deja lista. */
async function hear(of, url) {
  try {
    const r = await fetch(at(url))
    if (!r.ok || film !== of) return
    const src = URL.createObjectURL(await r.blob())
    if (film !== of) return URL.revokeObjectURL(src)
    of.audio = new Audio(src)
  } catch (error) {
    console.error("No se pudo preparar el sonido:", error)
  }
}
/** El sonido va detrás de la imagen: si se separan, se pone donde toca. */
function follow({ audio, paused, t, length }) {
  if (!audio) return
  if (paused || t >= length) return void (audio.paused || audio.pause())
  if (Math.abs(audio.currentTime - t) > 0.12) audio.currentTime = t
  // El navegador puede no dejar que suene nada hasta que se toque la página
  if (audio.paused) audio.play().catch(() => {})
}

/** Lo que hace falta para verla: las mallas que se doblan y los materiales que cambian. */
async function load({ buf, header, offset }) {
  const data = new Float32Array(buf, offset, header.reels.reduce((n, r) => Math.max(n, r.at + r.size * header.frames), 0)), reels = header.reels.map((r) => ({ ...r, now: new Float32Array(r.size) }))
  const by = (id, what) => reels.find((r) => r.id === id && r.what === what), made = { ...header, data, reels, t: 0, paused: false, start: 0, bent: new Map(), looks: [], touched: new Set(reels.map((r) => r.id)), by }
  await Promise.all([...objects.values()].filter((e) => e.mesh).map(async (e) => {
    const bones = e.rec.skin && by(e.rec.skin.rig, "bones"), morphs = by(e.rec.id, "morphs")
    if (by(e.rec.id, "flow")) {
      const mesh = await poured(e)
      if (mesh) made.bent.set(e.rec.id, mesh)
      return
    }
    if (!bones && !morphs) return
    if (bones) bones.now.set(data.subarray(bones.at, bones.at + bones.size))
    const mesh = await skinned(e, bones ? bones.now : IDENTITY)
    if (mesh) made.bent.set(e.rec.id, mesh)
  }))
  // Lo que cambia de malla, y lo que solo está un rato
  for (const reel of reels) if (reel.what === "shape" && !made.bent.has(reel.id)) {
    const e = objects.get(reel.id), extra = header.extras?.find((x) => x.id === reel.id)
    // Lo que empieza sin ninguna cara (un muro que se levanta desde nada) está en la escena, pero aún no tiene malla
    if (e?.mesh || extra || e?.rec.kind === "mesh") made.bent.set(reel.id, formed(e?.mesh ? e : null, e?.rec ?? extra, (i) => ({ buf, start: offset + header.forms[i] })))
  }
  for (const [id, mesh] of made.bent) {
    const e = objects.get(id)
    if (!e?.mesh) {
      if (mesh.userData.form) world.add(mesh)
      continue
    }
    made.touched.add(id)
    world.add(mesh)
    e.mesh.visible = false
    if (e.wire) e.wire.visible = false
  }
  // Un material que cambia se cambia en una copia: el de siempre lo comparten otras escenas
  for (const reel of reels) if (reel.what === "material") for (const e of objects.values()) {
    if (!e.mesh || e.rec.tex || !e.rec.materials.includes(reel.id)) continue
    const list = Array.isArray(e.mesh.material) ? [...e.mesh.material] : [e.mesh.material], ids = e.rec.materials, which = (i) => ids[e.shape.mixed ? i : e.shape.slot] ?? ids[0]
    list.forEach((m, i) => {
      if (which(i) !== reel.id) return
      list[i] = m.clone()
      made.looks.push({ reel, look: list[i] })
    })
    const old = e.mesh.material, look = Array.isArray(old) ? list : list[0]
    made.looks.push({ mesh: e.mesh, old })
    for (const mesh of [e.mesh, made.bent.get(e.rec.id)]) if (mesh) (mesh.material = look), (mesh.userData.painted = true)
  }
  return made
}
const NOTHING = new THREE.BufferGeometry()
/** Algo que cambia de malla (un bisel que crece, una silla que se estira): cada forma viene hecha, detrás de la película, y se monta cuando le toca. */
function formed(e, rec, where) {
  const made = [], mesh = new THREE.Mesh(e ? e.mesh.geometry : new THREE.BufferGeometry(), e?.mesh.material)
  mesh.matrixAutoUpdate = false
  if (rec.matrix) mesh.matrix.fromArray(rec.matrix)
  mesh.frustumCulled = false
  mesh.castShadow = mesh.receiveShadow = true
  mesh.visible = !!e || !!rec.visible
  mesh.userData.form = (i) => {
    if (i < 0) {
      if (e) (mesh.geometry = e.mesh.geometry), mesh.userData.painted || (mesh.material = e.mesh.material)
      else mesh.geometry = NOTHING
      return
    }
    if (!made[i]) {
      const { buf, start } = where(i), size = new DataView(buf).getUint32(start, true), shape = build({ buf, header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, start + 4, size))), offset: start + 4 + size })
      made[i] = { geo: shape.geo, look: slotMaterials(rec, shape) }
    }
    mesh.geometry = made[i].geo
    if (!mesh.userData.painted) mesh.material = made[i].look
  }
  mesh.userData.empty = () => {
    // La de siempre no es suya: se queda
    mesh.geometry = new THREE.BufferGeometry()
    made.forEach((m) => m?.geo.dispose())
  }
  return mesh
}
/** Un líquido que cae: en cada fotograma, otra forma. Se hacen según salen y se guardan mientras dure la película. */
async function poured(e) {
  const r = await binary(`/api/flow/${encodeURIComponent(e.rec.id)}?rev=${e.rec.meshRev}`)
  if (!r) return null
  const { lo, unit, frames, groups } = r.header, at = [], made = []
  let o = r.offset
  // Los que llevan las caras del anterior (−1) no las traen
  const faces = []
  for (const [i, [verts, quads, bytes]] of frames.entries()) {
    at.push(o)
    o += Math.ceil((verts * 6) / 4) * 4
    faces.push(quads < 0 ? faces[i - 1] : { at: o, quads, bytes })
    if (quads > 0) o += Math.ceil((quads * 4 * bytes) / 4) * 4
  }
  const steady = frames.length > 1 && frames.slice(1).every((f) => f[1] < 0)
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), e.mesh.material)
  mesh.matrixAutoUpdate = false
  mesh.matrix.fromArray(e.rec.matrix)
  mesh.frustumCulled = false
  mesh.castShadow = mesh.receiveShadow = true
  mesh.userData.pour = (i) => {
    if (i < 0) return
    if (steady && made[0]) {
      // Siempre las mismas caras: una sola forma que cambia, y no una por fotograma
      if (made.shown === i) return
      const P = new Uint16Array(r.buf, at[i], frames[i][0] * 3), to = made[0].attributes.position
      for (let k = 0; k < P.length; k++) to.array[k] = lo[k % 3] + P[k] * unit
      to.needsUpdate = true
      made[0].computeVertexNormals()
      made.shown = i
      return
    }
    if (steady) made.shown = i
    if (!made[steady ? 0 : i]) {
      const verts = frames[i][0], { quads, bytes } = faces[i], P = new Uint16Array(r.buf, at[i], verts * 3), Q = new (bytes === 4 ? Uint32Array : Uint16Array)(r.buf, faces[i].at, quads * 4), geo = new THREE.BufferGeometry(), index = new Uint32Array(quads * 6)
      for (let q = 0; q < quads; q++) index.set([Q[q * 4], Q[q * 4 + 1], Q[q * 4 + 2], Q[q * 4], Q[q * 4 + 2], Q[q * 4 + 3]], q * 6)
      geo.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(P, (v, k) => lo[k % 3] + v * unit), 3))
      geo.setIndex(new THREE.BufferAttribute(index, 1))
      if (groups && Array.isArray(mesh.material)) for (const [from, count, slot] of groups) geo.addGroup(from * 6, count * 6, slot)
      geo.computeVertexNormals()
      made[steady ? 0 : i] = geo
    }
    mesh.geometry = made[steady ? 0 : i]
  }
  mesh.userData.empty = () => made.forEach((g) => g?.dispose())
  return mesh
}
const IDENTITY = new Float32Array(new THREE.Matrix4().elements)
function unload(f) {
  for (const mesh of f.bent.values()) {
    world.remove(mesh)
    discard(mesh)
  }
  for (const { mesh, old, look } of f.looks) mesh ? (mesh.material = old) : look.dispose()
  for (const [id] of f.bent) {
    const e = objects.get(id)
    if (e?.wire) e.wire.visible = true
  }
}

const M = new THREE.Matrix4(), V = new THREE.Vector3()
onFrame((now) => {
  if (!film) return false
  // Al llegar al final se queda un momento antes de volver a empezar
  if (!film.paused) film.t = ((now - film.start) / 1000) % (film.length + 0.6)
  follow(film)
  const { data, frames } = film, t = Math.min(film.length, Math.max(0, film.t)), f = (t / film.length) * (frames - 1), i = Math.min(frames - 1, Math.floor(f)), j = Math.min(frames - 1, i + 1), u = f - i
  for (const r of film.reels) {
    const a = r.at + i * r.size, b = r.at + j * r.size
    // Lo que aparece o desaparece no se queda a medias
    for (let k = 0; k < r.size; k++) r.now[k] = r.what === "visible" || r.what === "flow" || r.what === "shape" ? data[a + k] : data[a + k] * (1 - u) + data[b + k] * u
  }
  for (const r of film.reels) {
    const e = objects.get(r.id), bent = film.bent.get(r.id)
    if (r.what === "matrix" && !e && bent) {
      bent.matrix.fromArray(r.now)
      bent.matrixWorldNeedsUpdate = true
    } else if (r.what === "visible" && !e && bent) bent.visible = r.now[0] > 0.5
    else if (r.what === "shape") bent?.userData.form?.(Math.round(r.now[0]))
    else if (r.what === "matrix" && e) {
      for (const x of [e.mesh, bent, e.mesh && e.wire]) if (x) {
        x.matrix.fromArray(r.now)
        x.matrixWorldNeedsUpdate = true
      }
      e.air?.mesh.userData.place(r.now)
    } else if (r.what === "visible" && e) {
      const on = r.now[0] > 0.5, shown = bent ?? e.mesh ?? e.air?.mesh
      if (shown) shown.visible = on
    } else if (r.what === "flow") (bent ?? e?.air?.mesh)?.userData.pour?.(Math.round(r.now[0]))
    else if (r.what === "morphs" && bent?.morphTargetInfluences) r.names.forEach((_, k) => (bent.morphTargetInfluences[k] = r.now[k]))
  }
  for (const { reel, look } of film.looks) if (reel) {
    const v = reel.now
    look.color.setRGB(v[0], v[1], v[2])
    look.opacity = v[3]
    look.transparent = v[3] < 1
    look.emissive.setRGB(v[4], v[5], v[6])
    look.emissiveIntensity = v[7]
    look.roughness = v[8]
    look.metalness = v[9]
  }
  // Los huesos que se dibujan, con los suyos
  for (const r of film.reels) if (r.what === "bones" || r.what === "matrix") {
    const e = objects.get(r.id)
    if (!e?.rec.rig || !e.bones || (r.what === "matrix" && film.by(r.id, "bones"))) continue
    const W = new THREE.Matrix4().fromArray(film.by(r.id, "matrix")?.now ?? e.rec.matrix), skin = film.by(r.id, "bones")?.now, heads = [], tails = []
    if (!skin) {
      // Solo cambia de sitio: los huesos, como estén
      M.fromArray(e.rec.matrix).invert().premultiply(W)
      for (const b of e.rec.rig.bones) heads.push(V.fromArray(b.head).applyMatrix4(M).toArray()), tails.push(V.fromArray(b.tail).applyMatrix4(M).toArray())
    } else e.rec.rig.rest.forEach((b, k) => {
      M.fromArray(skin, k * 16).premultiply(W)
      heads.push(V.fromArray(b.head).applyMatrix4(M).toArray())
      tails.push(V.fromArray(b.tail).applyMatrix4(M).toArray())
    })
    drawBones(e, heads, tails)
  }
  // Mirando por la cámara de la escena, se va con ella
  const cam = objects.get(scene.camera)?.rec, eye = cam && film.by(cam.id, "matrix"), lens = cam && film.by(cam.id, "lens")
  if (cam?.camera && (eye || lens) && currentView() === "camera") lookThrough({ ...cam, matrix: eye ? [...eye.now] : cam.matrix, camera: lens ? { ...cam.camera, lens: lens.now[0], ortho: lens.now[1] || null } : cam.camera }, scene.aspect)
  recount()
  bus.emit("film-time", t)
  return !film.paused
})
