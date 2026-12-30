// El modelo: pide al motor las mallas, los materiales y las texturas, y los convierte en objetos de three. Las formas se
// comparten: mil copias de una hoja son mil objetos con una sola geometría y una sola textura en la tarjeta gráfica.

import * as THREE from "three"
import { airMesh } from "./air.js"
import { $, bus } from "./dom.js"
import { flocksIn } from "./flocks.js"
import { at } from "./place.js"
import { camera, fitStage, onDraw, OVERLAY, renderer, sceneBox, setProbe, stir, wake, world } from "./stage.js"

/** id → { rec, mesh, wire, shape, bones, token } */
export const objects = new Map()
/** id → registro del motor */
export const materials = new Map()
export const view = { wire: false, bones: true, textures: true }

// ------------------------------------------------------------------ geometría compartida
const shapes = new Map() // número de forma → { id, loading, geo, edges, mixed, slot, chord, users, used, idle }
/** Formas que ya no usa nadie y se guardan por si vuelven (al repasar los pasos), y cuántas hay ahora. */
const IDLE_SHAPES = 400
let idle = 0

// El navegador no aguanta miles de peticiones a la vez (un salón entero son más de mil piezas con tres mapas) y solo lleva seis a la par: se piden de pocas en pocas
const LANES = 10, first = [], later = []
let going = 0
/** Pide algo al motor y espera su turno; las texturas, detrás de las formas y de la película. Null si ya no está; un error, con lo que haya dicho el motor. */
async function pull(url, line = first) {
  // Las texturas tardan, y no pueden ocupar las seis: queda sitio para lo demás
  while (going >= (line === later ? 4 : LANES)) await new Promise((go) => line.push(go))
  going++
  try {
    const res = await fetch(at(url))
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    if ((res.headers.get("Content-Type") ?? "").includes("json")) throw new Error(JSON.parse(new TextDecoder().decode(buf)).error?.message ?? "El motor no ha podido.")
    return { res, buf }
  } finally {
    going--
    ;(first.shift() ?? later.shift())?.()
  }
}

async function binary(url) {
  const got = await pull(url)
  if (!got) return null
  const { buf } = got, headerLength = new DataView(buf).getUint32(0, true)
  return { buf, header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerLength))), offset: 4 + headerLength }
}
export { binary }

/** Cuántas formas se han pedido desde la última vez que se puso a cero, y cuántas han llegado: lo que falta para verlo entero. */
export const arrivals = { asked: 0, came: 0 }
/** La forma de un registro: la que ya hay, o la que se está pidiendo. */
function shapeOf(rec) {
  let s = shapes.get(rec.geo)
  if (!s) {
    s = { id: rec.geo, geo: null, users: 0, used: performance.now(), idle: true }
    idle++
    arrivals.asked++
    s.at = `${encodeURIComponent(rec.id)}?rev=${rec.meshRev}`
    s.loading = binary(`/api/geometry/${s.at}`).then((r) => r && Object.assign(s, build(r), { loading: null })).catch((error) => console.error(`No se pudo cargar la forma de ${rec.id}:`, error)).then((ok) => (arrivals.came++, ok || forgetShape(s), ok))
    shapes.set(rec.geo, s)
  }
  return s
}
/** Va pidiendo la forma de algo que se verá enseguida. */
export const prefetch = (rec) => void ((rec.kind === "mesh" || rec.kind === "particles") && rec.faces > 0 && shapeOf(rec))

/** Unas listas que llegan una detrás de otra, cada una en un múltiplo de cuatro. */
export function lists({ buf, offset }) {
  let at = offset
  return (Type, n) => {
    const l = new Type(buf, at, n)
    at += (l.byteLength + 3) & ~3
    return l
  }
}

/** La forma llega lista para la tarjeta: esquinas sin repetir y triángulos por materiales (src/server/shapes.ts). */
export function build(r) {
  const { corners, wide, tris, groups, min, max, radius, chord, edges } = r.header, take = lists(r), geo = new THREE.BufferGeometry(), mixed = groups.length > 1, slot = groups[0]?.[0] ?? 0
  geo.setAttribute("position", new THREE.BufferAttribute(take(Float32Array, corners * 3), 3))
  geo.setAttribute("normal", new THREE.BufferAttribute(take(Int16Array, corners * 4), 4, true))
  geo.setIndex(new THREE.BufferAttribute(take(wide ? Uint32Array : Uint16Array, tris * 3), 1))
  if (mixed) for (const [s, start, count] of groups) geo.addGroup(start, count, s)
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max))
  geo.boundingSphere = new THREE.Sphere(geo.boundingBox.getCenter(new THREE.Vector3()), radius)
  return { geo, mixed, slot, top: mixed ? Math.max(...groups.map((g) => g[0])) : slot, chord, lined: edges }
}

/** Le pone las UV: donde se corta el desplegado, una esquina se parte en dos. Los triángulos siguen en el mismo orden. */
async function unfold(shape) {
  const r = await binary(`/api/uv/${shape.at}`), { geo } = shape
  if (!r || geo.getAttribute("uv")) return
  const { corners: n, wide, tris } = r.header, take = lists(r), uv = take(Float32Array, n * 2), from = take(Uint32Array, n), index = take(wide ? Uint32Array : Uint16Array, tris * 3)
  // Lo que ya estuviera en la tarjeta se suelta: se vuelve a subir así
  geo.dispose()
  for (const [name, size] of [["position", 3], ["normal", 4]]) {
    const old = geo.getAttribute(name), was = old.array, now = new was.constructor(n * size)
    for (let i = 0; i < n; i++) for (let c = 0, a = from[i] * size, b = i * size; c < size; c++) now[b + c] = was[a + c]
    geo.setAttribute(name, new THREE.BufferAttribute(now, size, old.normalized))
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2))
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  shape.from = from
}

/** Las aristas de una forma, para dibujar su malla: null si aún no están. Se piden la primera vez que hacen falta; `then`, cuando lleguen. */
export function edgesOf(shape, then) {
  if (shape.edges || !shape.lined) return shape.edges ?? null
  shape.tracing ??= binary(`/api/edges/${shape.at}`).then((r) => {
    if (!r?.header.edges) return void (shape.lined = false)
    shape.edges = new THREE.BufferGeometry()
    // Una vez en la tarjeta, aquí no hacen falta: nadie señala una arista
    shape.edges.setAttribute("position", new THREE.BufferAttribute(lists(r)(Float32Array, r.header.edges * 6), 3).onUpload(function () { this.array = null }))
    shape.edges.boundingSphere = shape.geo.boundingSphere
  }).catch((error) => console.error("No se pudieron cargar las aristas:", error))
  if (then) shape.tracing.then(() => shape.edges && then())
  return null
}

function forgetEdges() {
  for (const s of shapes.values()) {
    s.edges?.dispose()
    s.edges = s.tracing = null
  }
}

function hold(shape) {
  if (shape.idle) idle--
  shape.idle = false
  shape.users++
}
function release(shape) {
  if (!shape || --shape.users) return
  shape.used = performance.now()
  shape.idle = true
  if (++idle <= IDLE_SHAPES) return
  for (const s of [...shapes.values()].filter((s) => s.idle && s.geo).sort((a, b) => a.used - b.used).slice(0, IDLE_SHAPES / 4)) {
    s.geo.dispose()
    s.edges?.dispose()
    forgetShape(s)
  }
}
function forgetShape(shape) {
  if (shape.idle) idle--
  shape.idle = false
  shapes.delete(shape.id)
}

// ------------------------------------------------------------------ materiales lisos
const plain = new Map() // clave → MeshStandardMaterial o MeshPhysicalMaterial
const DEFAULT = { color: "#8ccdd6", metallic: 0, roughness: 0.7, emissive: "#000000", emissiveStrength: 0, opacity: 1 }
const OFFSET = { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, envMapIntensity: 0.85 }

/** ¿Tiene algo que solo sabe pintar el material físico de three (vidrio, barniz, pelusilla…)? */
const isPhysical = (rec) => !!(rec.transmission || rec.coat || rec.sheen || rec.film || (rec.specular !== undefined && rec.specular !== 1))

/** Lo que va más allá de color, metal y rugosidad. La luz interior y la lámina translúcida solo se ven en el render. */
function physical(m, rec) {
  if (!m.isMeshPhysicalMaterial) return
  m.ior = rec.ior ?? 1.5
  m.specularIntensity = rec.specular ?? 1
  m.clearcoat = rec.coat ?? 0
  m.clearcoatRoughness = rec.coatRoughness ?? 0.05
  m.sheen = rec.sheen ?? 0
  m.sheenColor.set(rec.sheenColor ?? "#ffffff")
  m.sheenRoughness = rec.sheenRoughness ?? 0.4
  m.transmission = rec.transmission ?? 0
  m.dispersion = rec.dispersion ?? 0
  m.iridescence = rec.film ? 1 : 0
  m.iridescenceIOR = rec.filmIor ?? 1.33
  m.iridescenceThicknessMinimum = m.iridescenceThicknessMaximum = rec.film ?? 0
  if (rec.transmission) {
    m.thickness = 0.02 // cada objeto pone después el suyo (chordOf)
    m.attenuationColor.set(rec.attenuationColor ?? "#ffffff")
    m.attenuationDistance = rec.attenuationColor ? (rec.attenuationDistance ?? 0.1) : Infinity
    m.side = THREE.FrontSide
  }
}

/** El material de una ranura: el del documento o, si lleva capas, teñido con su color y brillo medios. El vidrio, según lo grueso que sea. */
function smoothMaterial(id, tint, chord) {
  const base = materials.get(id) ?? materials.get("default") ?? DEFAULT, rec = tint ? { ...base, ...tint } : base
  const thick = rec.transmission ? Number(Math.max(1e-4, chord).toPrecision(2)) : 0, key = JSON.stringify([rec, thick])
  let m = plain.get(key)
  if (!m) {
    m = new (isPhysical(rec) ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)(OFFSET)
    physical(m, rec)
    m.color.set(rec.color)
    m.metalness = rec.metallic
    m.roughness = rec.roughness
    m.emissive.set(rec.emissive ?? "#000000")
    m.emissiveIntensity = rec.emissiveStrength ?? 0
    m.opacity = rec.opacity ?? 1
    m.transparent = m.opacity < 1
    if (thick) m.thickness = thick
    plain.set(key, m)
    if (plain.size > 900) {
      const [first, old] = plain.entries().next().value
      old.dispose()
      plain.delete(first)
    }
  }
  return m
}

export function slotMaterials(rec, shape) {
  const ids = rec.materials.length ? rec.materials : ["default"], pick = (i) => smoothMaterial(ids[i] ?? ids[0], rec.tints && (rec.tints[i] ?? rec.tints[0]), shape.chord)
  return shape.mixed ? Array.from({ length: shape.top + 1 }, (_, i) => pick(i)) : pick(shape.slot)
}

// ------------------------------------------------------------------ texturas horneadas
// Un objeto con capas llega con `tex`: la clave de su textura, qué mapas tiene y a qué tamaño. El motor los hornea en
// segundo plano; mientras tanto se ve con su color medio, luego en baja resolución y al final a tamaño completo. Lo que
// tiene la misma clave comparte textura, también entre un paso del historial y otro.
const skins = new Map() // clave → { key, material, size, loading, users, used, bytes }
const TEXTURE_BYTES = 700e6
let textureBytes = 0
const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy())

async function fetchMap(key, map, size, last) {
  const got = await pull(`/api/texture/${key}/${map}?size=${size}${last ? "&last" : ""}`, later)
  if (!got) return null
  const { res, buf } = got, data = new Uint8Array(buf), n = Number(res.headers.get("X-Kulture-Size")) || size
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  // Color y emisión van en sRGB; rugosidad, metal y normales son números, no colores
  if (map === "color" || map === "emissive") t.colorSpace = THREE.SRGBColorSpace
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = maxAniso
  t.needsUpdate = true
  // Una vez en la tarjeta, los puntos no hacen falta aquí: los de una habitación son cientos de megas
  t.onUpdate = () => void (t.image.data = null)
  return { t, alpha: res.headers.get("X-Kulture-Alpha"), glass: res.headers.get("X-Kulture-Glass") === "1", glow: Number(res.headers.get("X-Kulture-Max-Emission")) || 0 }
}

const MAPS = ["map", "roughnessMap", "normalMap", "emissiveMap"]
const dropMaps = (m) => MAPS.forEach((k) => m[k]?.dispose())
/** Dos objetos comparten textura si su dibujo es el mismo y también lo que no va en los mapas (barniz, vidrio…). */
const skinKey = (rec) => {
  const b = materials.get(rec.materials[0]) ?? {}
  return `${rec.tex.key}|${[b.ior, b.film, b.filmIor, b.dispersion, b.specular, b.coat, b.coatRoughness, b.sheen, b.sheenColor, b.sheenRoughness, b.transmission, b.attenuationColor, b.attenuationDistance].join()}`
}

/** Prepara (primero pequeña, después completa) la textura de un registro. `changed` avisa cada vez que hay una mejor. */
function skinOf(rec, shape, changed) {
  const key = skinKey(rec), { tex } = rec
  let s = skins.get(key)
  if (!s) skins.set(key, (s = { key, material: null, size: 0, loading: null, users: 0, used: 0, bytes: 0 }))
  if ((s.size < tex.size || !shape.geo.getAttribute("uv")) && !s.loading) {
    const base = materials.get(rec.materials[0]) ?? {}
    s.loading = (async () => {
      if (!shape.geo.getAttribute("uv")) await (shape.unfolding ??= unfold(shape).finally(() => (shape.unfolding = null)))
      if (!shape.geo.getAttribute("uv")) return
      if (s.size >= tex.size) return changed(s) // la misma textura en una forma nueva: solo le faltaban las UV
      for (const size of tex.size > tex.low && !s.size ? [tex.low, tex.size] : [tex.size]) {
        const maps = await Promise.all(tex.maps.map((m) => fetchMap(tex.key, m, size, size === tex.size)))
        if (maps.some((m) => !m)) return maps.forEach((m) => m?.t.dispose())
        const old = s.material
        s.material = texturedMaterial(base, Object.fromEntries(tex.maps.map((m, i) => [m, maps[i]])), shape.chord)
        s.size = size
        textureBytes -= s.bytes
        textureBytes += s.bytes = maps.length * size * size * 4 * 1.34
        changed(s)
        if (old) {
          dropMaps(old)
          old.dispose()
        }
      }
    })().catch((error) => console.error(`No se pudo poner la textura de ${rec.id}:`, error)).finally(() => (s.loading = null))
  }
  return s
}

function texturedMaterial(base, by, chord) {
  // Las UV del atlas tienen la v hacia abajo: por eso el verde del mapa de normales va invertido
  const m = new (isPhysical(base) || by.orm.glass ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({
    ...OFFSET, map: by.color.t, roughnessMap: by.orm.t, metalnessMap: by.orm.t, roughness: 1, metalness: 1,
    // Lo recortado (hojas, rejas) se ve o no se ve; mezclarlo da halos y hojas de atrás por delante
    transparent: by.color.alpha === "blend", alphaTest: by.color.alpha === "mask" ? 0.5 : 0,
  })
  physical(m, base)
  m.thickness = Math.max(1e-4, chord)
  if (by.orm.glass) {
    // El vidrio no es igual en todo el objeto (una etiqueta, un tapón): va en el rojo del mapa de rugosidad y metal
    m.transmission = 1
    m.transmissionMap = by.orm.t
  }
  if (by.normal) {
    m.normalMap = by.normal.t
    m.normalScale = new THREE.Vector2(1, -1)
  }
  if (by.emissive) {
    m.emissiveMap = by.emissive.t
    m.emissive.set(0xffffff)
    m.emissiveIntensity = by.emissive.glow
  }
  return m
}

function wear(entry, skin) {
  if (entry.skin === skin) return
  if (entry.skin) {
    entry.skin.users--
    entry.skin.used = performance.now()
  }
  entry.skin = skin
  if (skin) skin.users++
  if (textureBytes < TEXTURE_BYTES) return
  for (const s of [...skins.values()].filter((x) => !x.users && x.material && !x.loading).sort((a, b) => a.used - b.used)) {
    dropMaps(s.material)
    s.material.dispose()
    skins.delete(s.key)
    if ((textureBytes -= s.bytes) < TEXTURE_BYTES * 0.8) break
  }
}

/**
 * Mil copias comparten una textura y cada una lleva su tono (`rec.tone`). En una bandada lo lleva cada pieza; suelta, un material suyo,
 * igual que el de todas pero teñido.
 */
const toned = new WeakMap() // material → Map(tono → material)
function dyed(material, tone) {
  if (!tone) return material
  let by = toned.get(material)
  if (!by) toned.set(material, (by = new Map()))
  const key = tone.join()
  if (!by.has(key)) {
    const m = material.clone()
    m.color.setRGB(...tone)
    by.set(key, m)
  }
  return by.get(key)
}

/** Con qué se pinta un objeto ahora: su textura si ya llegó, o sus materiales lisos. */
function paint(entry) {
  const { rec, mesh, shape } = entry
  if (!mesh) return
  recount()
  if (rec.tex) {
    const known = skins.get(skinKey(rec))
    if (view.textures || known?.material) {
      const skin = view.textures ? skinOf(rec, shape, (s) => {
        // Llega para todos los que la llevan, no solo para el que la pidió
        for (const e of objects.values()) if (e.skin === s && e.mesh && e.rec.tex && s.key === skinKey(e.rec)) paint(e)
      }) : known
      wear(entry, skin)
      if (skin.material && shape.geo.getAttribute("uv")) {
        mesh.material = dyed(skin.material, rec.tone)
        Object.assign(mesh.userData, { shared: rec.tone ? skin.material : null, tone: rec.tone })
        return stir()
      }
    } else wear(entry, null)
  } else wear(entry, null)
  mesh.userData.shared = null
  mesh.material = slotMaterials(rec, shape)
  stir()
}
export const repaint = () => objects.forEach(paint)
// Si la tarjeta se queda sin nada (se reinicia su controlador), lo que ya no está aquí se vuelve a pedir: el navegador lo tiene guardado
renderer.domElement.addEventListener("webglcontextrestored", () => {
  forgetEdges()
  objects.forEach(drawWire)
  for (const s of skins.values()) {
    s.material = null
    s.size = 0
  }
  repaint()
})

// ------------------------------------------------------------------ copias
export const flocks = flocksIn(world)
let stale = false
/** Algo ha cambiado de sitio, de forma, de material o de visible a oculto: antes del siguiente dibujo se vuelve a ver qué va con qué. */
export const recount = () => void (stale = true)
onDraw(() => {
  if (stale) flocks.arrange(objects.values(), view.wire ? edgesOf : undefined)
  stale = false
})

// ------------------------------------------------------------------ objetos
/** Crea o pone al día un objeto. Devuelve si ha cambiado su forma o su sitio. */
export async function applyRecord(rec) {
  let entry = objects.get(rec.id)
  if (!entry) objects.set(rec.id, (entry = { rec, mesh: null, wire: null, shape: null, skin: null, bones: null, line: null, token: 0 }))
  const old = entry.rec, token = ++entry.token
  entry.rec = rec
  if (rec.kind === "rig" && rec.rig) {
    drop(entry)
    drawBones(entry, rec.rig.bones.map((b) => b.head), rec.rig.bones.map((b) => b.tail))
    entry.bones.visible = view.bones && rec.visible
    wake()
    return old !== rec
  }
  if (rec.kind === "volume") {
    if (entry.air?.rev !== rec.meshRev) {
      const data = await binary(`/api/air/${encodeURIComponent(rec.id)}?rev=${rec.meshRev}`).catch(() => null)
      if (token !== entry.token || objects.get(rec.id) !== entry) return false
      drop(entry)
      if (!data) return false
      const mesh = airMesh(data)
      entry.air = { rev: rec.meshRev, mesh }
      mesh.userData.id = rec.id
      world.add(mesh)
    }
    const { mesh } = entry.air
    mesh.userData.place(rec.matrix)
    mesh.visible = rec.visible
    wake()
    return old !== rec
  }
  if (rec.kind === "curve" && rec.curve) {
    if (entry.line?.rev !== rec.meshRev || rec.matrix.some((v, i) => v !== old.matrix[i])) {
      drop(entry)
      drawCurve(entry)
    }
    entry.line.group.visible = rec.visible
    wake()
    return old !== rec
  }
  if ((rec.kind !== "mesh" && rec.kind !== "particles") || !(rec.faces > 0)) {
    drop(entry)
    return old !== rec
  }
  const fresh = entry.shape?.id !== rec.geo
  if (fresh) {
    const shape = shapeOf(rec)
    if (shape.loading) await shape.loading
    if (token !== entry.token || objects.get(rec.id) !== entry) return false // llegó una versión más nueva mientras tanto
    if (!shape.geo) return false
    drop(entry)
    hold(shape)
    entry.shape = shape
    entry.mesh = new THREE.Mesh(shape.geo)
    entry.mesh.castShadow = entry.mesh.receiveShadow = true
    entry.mesh.matrixAutoUpdate = false
    entry.mesh.userData.id = rec.id
  }
  paint(entry)
  const m = entry.mesh.matrix, moved = fresh || rec.matrix.some((v, i) => Math.abs(m.elements[i] - v) > 1e-9)
  m.fromArray(rec.matrix)
  entry.mesh.matrixWorldNeedsUpdate = true
  entry.mesh.visible = rec.visible
  drawWire(entry)
  recount()
  stir()
  return moved
}

// Sin ocupar profundidad: así da igual en qué orden se dibujen
const wireLook = new THREE.LineBasicMaterial({ color: 0xe9e2ff, transparent: true, opacity: 0.3, depthWrite: false })
function drawWire(entry) {
  const edges = view.wire && entry.mesh && entry.rec.visible ? edgesOf(entry.shape, () => (drawWire(entry), recount(), wake())) : null
  if (entry.wire && entry.wire.geometry !== edges) {
    world.remove(entry.wire)
    entry.wire = null
  }
  if (!edges) return
  if (!entry.wire) {
    entry.wire = new THREE.LineSegments(edges, wireLook)
    entry.wire.matrixAutoUpdate = false
  }
  entry.wire.matrix.copy(entry.mesh.matrix)
  entry.wire.matrixWorldNeedsUpdate = true
}
export function setWire(on) {
  view.wire = on
  objects.forEach(drawWire)
  if (!on) forgetEdges()
  recount()
  wake()
}

function drop(entry) {
  if (entry.mesh) world.remove(entry.mesh)
  if (entry.wire) world.remove(entry.wire)
  if (entry.air) {
    world.remove(entry.air.mesh)
    entry.air.mesh.userData.free()
    entry.air = null
  }
  if (entry.line) {
    world.remove(entry.line.group)
    entry.line.geo.dispose()
    entry.line = null
  }
  release(entry.shape)
  wear(entry, null)
  entry.mesh = entry.wire = entry.shape = null
  recount()
}

export function removeObject(id) {
  const entry = objects.get(id)
  if (!entry) return
  drop(entry)
  dropBones(entry)
  objects.delete(id)
  stir()
}

/** De una escena enorme llegan antes las piezas que sus colores: se les ponen a las que siguen como estaban. */
export function dressUp(pieces) {
  for (const { id, ...looks } of pieces) {
    const e = objects.get(id)
    if (!e || e.rec.tex) continue
    Object.assign(e.rec, looks)
    paint(e)
  }
}

/** Pone la escena entera: lo que no está en la lista se quita. Devuelve los ids de lo que ha cambiado de forma o de sitio. */
export async function applyScene(state) {
  materials.clear()
  for (const m of state.materials) materials.set(m.id, m)
  const ids = new Set(state.objects.map((o) => o.id))
  for (const id of [...objects.keys()]) if (!ids.has(id)) removeObject(id)
  // Primero las formas pequeñas: con casi todas las piezas puestas se ve ya qué es, y lo que pesa (un personaje, una alfombra) entra al final
  for (const rec of state.objects.filter((r) => r.visible).sort((a, b) => a.faces - b.faces)) prefetch(rec)
  const moved = await Promise.all(state.objects.map((rec) => applyRecord(rec)))
  // El árbol sigue el orden del documento
  for (const { id } of state.objects) {
    const e = objects.get(id)
    objects.delete(id)
    if (e) objects.set(id, e)
  }
  measure()
  return state.objects.filter((_, i) => moved[i]).map((o) => o.id)
}

const box = new THREE.Box3()
/** La caja de una pieza en el mundo, sin lo que cuelga de ella. */
export const ownBox = (e) => new THREE.Box3().copy(e.shape.geo.boundingBox).applyMatrix4(e.mesh.matrix)
/** La caja de un objeto en el mundo o, si es un grupo, la de todo lo que lleva dentro. */
export function boxOf(id) {
  const e = objects.get(id), out = e?.mesh ? ownBox(e) : e?.line ? e.line.geo.boundingBox.clone() : new THREE.Box3()
  for (const x of objects.values()) if (x.rec.parent === id && x.rec.visible) out.union(boxOf(x.rec.id))
  return out
}

/** Vuelve a medir la escena y ajusta a ella las luces y el suelo. */
export function measure() {
  const old = sceneBox.clone()
  sceneBox.makeEmpty()
  for (const e of objects.values()) if (e.rec.visible) {
    if (e.mesh) sceneBox.union(box.copy(e.shape.geo.boundingBox).applyMatrix4(e.mesh.matrix))
    else if (e.line) sceneBox.union(e.line.geo.boundingBox)
  }
  // El humo entra en el encuadre salvo que sea mucho mayor que lo demás, como en el motor
  for (const e of objects.values()) if (e.air && e.rec.visible) {
    const all = box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)).applyMatrix4(e.air.mesh.matrix).union(sceneBox)
    if (sceneBox.isEmpty() || all.getSize(new THREE.Vector3()).length() <= 3 * sceneBox.getSize(new THREE.Vector3()).length()) sceneBox.copy(all)
  }
  if (!old.equals(sceneBox)) fitStage()
  bus.emit("model")
}

// ------------------------------------------------------------------ qué pieza hay bajo el ratón
const ray = new THREE.Raycaster(), point = new THREE.Vector2()
function hitAt(x, y, camera, width, height) {
  point.set((x / width) * 2 - 1, 1 - (y / height) * 2)
  ray.setFromCamera(point, camera)
  let best = null
  // Primero las cajas: solo se miran los triángulos de lo que puede estar delante
  const near = [...objects.values()].filter((e) => e.mesh && e.rec.visible).map((e) => ({ e, d: ray.ray.intersectBox(box.copy(e.shape.geo.boundingBox).applyMatrix4(e.mesh.matrix), new THREE.Vector3())?.distanceTo(ray.ray.origin) ?? Infinity }))
  for (const { e, d } of near.sort((a, b) => a.d - b.d)) {
    if (!(d < Infinity) || (best && d > best.distance)) break
    e.mesh.matrixWorld.copy(e.mesh.matrix)
    const hit = ray.intersectObject(e.mesh, false)[0]
    if (hit && (!best || hit.distance < best.distance)) best = { id: e.rec.id, distance: hit.distance, point: hit.point.clone() }
  }
  return best
}
/** La pieza que hay en un punto de la ventana, o null. */
export const pieceAt = (...where) => hitAt(...where)?.id ?? null
{
  const canvas = $("canvas")
  setProbe((x, y) => hitAt(x, y, camera, canvas.clientWidth, canvas.clientHeight)?.point ?? null)
}

// ------------------------------------------------------------------ curvas
// Una línea con un punto donde empieza; lo que queda detrás de algo se ve más tenue. Llega ya en su sitio del mundo.
const CURVE = "#b9a2ff", lineLook = [0.95, 0.28].map((opacity, i) => new THREE.LineBasicMaterial({ color: CURVE, transparent: true, opacity, depthTest: !i })), dotLook = new THREE.PointsMaterial({ color: CURVE, size: 7, sizeAttenuation: false, transparent: true, depthTest: false })
function drawCurve(entry) {
  const { points, closed } = entry.rec.curve, geo = new THREE.BufferGeometry().setFromPoints([...points, ...(closed ? [points[0]] : [])].map((p) => new THREE.Vector3(...p))), start = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...points[0])]), group = new THREE.Group()
  geo.computeBoundingBox()
  group.add(...lineLook.map((look) => new THREE.Line(geo, look)), new THREE.Points(start, dotLook))
  for (const o of group.children) {
    o.renderOrder = 8
    o.layers.set(OVERLAY)
  }
  entry.line = { rev: entry.rec.meshRev, group, geo }
  world.add(group)
}

// ------------------------------------------------------------------ esqueletos
// Los huesos se dibujan encima de todo, como rayos X: izquierda (.l) naranja, derecha (.r) azul, centro amarillo.
const BONE_COLOR = { l: new THREE.Color("#ff9a6b"), r: new THREE.Color("#6bc4ff"), c: new THREE.Color("#f4e58a") }
const sideOf = (name) => (/[._-][lL]$/.test(name) ? "l" : /[._-][rR]$/.test(name) ? "r" : "c")

export function drawBones(entry, heads, tails) {
  const n = heads.length
  if (!entry.bones || entry.bones.userData.n !== n) {
    dropBones(entry)
    const lineGeo = new THREE.BufferGeometry(), dotGeo = new THREE.BufferGeometry(), colors = new Float32Array(n * 6), dotColors = new Float32Array(n * 3)
    entry.rec.rig.bones.forEach((b, i) => {
      const c = BONE_COLOR[sideOf(b.name)]
      colors.set([c.r, c.g, c.b, c.r * 0.55, c.g * 0.55, c.b * 0.55], i * 6)
      dotColors.set([c.r, c.g, c.b], i * 3)
    })
    lineGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 6), 3))
    lineGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3))
    dotGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3))
    dotGeo.setAttribute("color", new THREE.BufferAttribute(dotColors, 3))
    const xray = { vertexColors: true, depthTest: false, transparent: true, opacity: 0.95 }
    const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial(xray)), dots = new THREE.Points(dotGeo, new THREE.PointsMaterial({ ...xray, size: 6, sizeAttenuation: false }))
    lines.renderOrder = dots.renderOrder = 10
    lines.layers.set(OVERLAY)
    dots.layers.set(OVERLAY)
    entry.bones = new THREE.Group()
    entry.bones.add(lines, dots)
    entry.bones.userData = { n, lines, dots }
    world.add(entry.bones)
  }
  const { lines, dots } = entry.bones.userData, lp = lines.geometry.getAttribute("position"), dp = dots.geometry.getAttribute("position")
  for (let i = 0; i < n; i++) {
    lp.array.set(heads[i], i * 6)
    lp.array.set(tails[i], i * 6 + 3)
    dp.array.set(heads[i], i * 3)
  }
  lp.needsUpdate = dp.needsUpdate = true
  lines.geometry.computeBoundingSphere()
  dots.geometry.computeBoundingSphere()
}
function dropBones(entry) {
  if (!entry.bones) return
  world.remove(entry.bones)
  for (const o of entry.bones.children) {
    o.geometry.dispose()
    o.material.dispose()
  }
  entry.bones = null
}
export function setBones(on) {
  view.bones = on
  for (const e of objects.values()) if (e.bones) e.bones.visible = on && e.rec.visible
  wake()
}
