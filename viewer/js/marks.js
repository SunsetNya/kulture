// Lo que se dibuja sobre el modelo: el cursor de cada IA, la malla que se enciende donde acaba de trabajar y las medidas
// de la pieza elegida.

import * as THREE from "three"
import { $, bus, calm, dims, esc, length } from "./dom.js"
import { agents, badge } from "./identity.js"
import { boxOf, edgesOf, objects } from "./model.js"
import { afterFrame, camera, free, onFrame, onPaint, OVERLAY, pin, wake, world } from "./stage.js"

const layer = $("marks"), canvas = $("canvas"), P = new THREE.Vector3()
/** Punto del mundo → píxel de la ventana; null si queda detrás de la cámara. */
function project(x, y, z) {
  P.set(x, y, z).project(camera)
  return P.z > 1 ? null : [(P.x * 0.5 + 0.5) * canvas.clientWidth, (0.5 - P.y * 0.5) * canvas.clientHeight]
}

// ------------------------------------------------------------------ cursores
const REST = 4500
bus.on("agent", (a) => {
  const el = document.createElement("div")
  el.className = "cursor is-away"
  el.style.setProperty("--c", a.color)
  el.innerHTML = `<svg class="cursor__arrow" viewBox="0 0 28 28"><path d="M4.2 3.4c-.5-1.3.8-2.5 2-1.9L24.8 10.3c1.3.6 1.2 2.5-.2 2.9l-7.5 2.3-3.6 7.2c-.6 1.3-2.5 1.1-2.9-.2z"/></svg>` +
    `<div class="cursor__tag">${badge(a.shape)}<span class="cursor__name">${esc(a.name)}</span><span class="cursor__doing"></span></div>`
  layer.append(el)
  a.el = el
  a.at = new THREE.Vector3()
  a.shown = false
  a.wide = 0
})
bus.on("gone", (a) => a.el.remove())
/** Una IA trabaja aquí: su cursor va hasta el punto. */
export function pointAt(a, focus, label) {
  if (focus) {
    a.focus = new THREE.Vector3(...focus)
    if (!a.shown) a.at.copy(a.focus)
  }
  a.seen = performance.now()
  a.el.querySelector(".cursor__doing").textContent = label
  a.wide = a.el.querySelector(".cursor__tag").offsetWidth
  wake(REST + 300)
}
export function hideCursors() {
  for (const a of agents.values()) a.seen = 0
  wake()
}
onFrame((now, dt) => {
  let moving = false
  for (const a of agents.values()) {
    a.shown = !!a.focus && a.seen > 0 && now - a.seen < REST
    if (!a.shown) continue
    a.at.lerp(a.focus, calm.matches ? 1 : 1 - Math.exp(-dt / 0.11))
    moving = moving || a.at.distanceToSquared(a.focus) > 1e-9
  }
  return moving
})
afterFrame(() => {
  const used = []
  for (const a of agents.values()) {
    const at = a.shown ? project(a.at.x, a.at.y, a.at.z) : null
    a.el.classList.toggle("is-away", !at)
    if (!at) continue
    let [x, y] = at
    // Si trabaja en algo que tapan los paneles, el cursor espera en el borde de lo que se ve
    x = Math.min(free.x + free.w - 34, Math.max(free.x + 8, x))
    y = Math.min(free.y + free.h - 58, Math.max(free.y + 4, y))
    // Dos en el mismo sitio: el segundo rótulo baja para que se lean los dos
    let down = 0
    while (used.some(([u, v]) => Math.abs(u - x) < 130 && Math.abs(v - (y + down)) < 30)) down += 32
    used.push([x, y + down])
    // Si el rótulo se metería debajo de un panel, va al otro lado de la flecha
    a.el.classList.toggle("is-left", x + 22 + a.wide > free.x + free.w)
    a.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
    a.el.style.setProperty("--down", `${down}px`)
  }
})

// ------------------------------------------------------------------ la malla que se enciende
const flashes = []
const FLASH = 1700
/** Dibuja las aristas de lo que una IA acaba de cambiar: nacen donde ha trabajado, se extienden y se apagan. */
export function flash(id, color, focus) {
  const entry = objects.get(id), edges = entry?.mesh && flashes.length <= 40 && edgesOf(entry.shape, () => objects.get(id)?.shape === entry.shape && flash(id, color, focus))
  if (!edges) return
  const sphere = entry.shape.geo.boundingSphere, scale = entry.mesh.matrix.getMaxScaleOnAxis(), radius = Math.max(1e-6, sphere.radius * scale)
  const at = focus ? new THREE.Vector3(...focus) : sphere.center.clone().applyMatrix4(entry.mesh.matrix)
  const line = new THREE.LineSegments(edges, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uAt: { value: at }, uReach: { value: 0 }, uSize: { value: radius }, uFade: { value: 1 }, uColor: { value: new THREE.Color(color).lerp(new THREE.Color("#ffffff"), 0.45) } },
    vertexShader: "varying vec3 vP; void main() { vec4 w = modelMatrix * vec4(position, 1.); vP = w.xyz; vec4 v = viewMatrix * w; v.xyz *= .9985; gl_Position = projectionMatrix * v; }",
    fragmentShader: "varying vec3 vP; uniform vec3 uAt, uColor; uniform float uReach, uSize, uFade; void main() { float d = distance(vP, uAt) / uSize, a = (1. - smoothstep(uReach * .55, uReach, d)) * exp(-d * .9) * uFade; if (a < .01) discard; gl_FragColor = vec4(linearToOutputTexel(vec4(uColor, 1.)).rgb, a); }",
  }))
  line.matrixAutoUpdate = false
  line.matrix.copy(entry.mesh.matrix)
  line.renderOrder = 5
  line.layers.set(OVERLAY)
  world.add(line)
  flashes.push({ line, born: performance.now() })
  wake(FLASH + 60)
}
onFrame((now) => {
  for (let i = flashes.length - 1; i >= 0; i--) {
    const { line, born } = flashes[i], t = (now - born) / FLASH, u = line.material.uniforms
    if (t >= 1) {
      world.remove(line)
      line.material.dispose()
      flashes.splice(i, 1)
      continue
    }
    u.uReach.value = calm.matches ? 3 : 0.1 + 3 * (1 - (1 - Math.min(1, t / 0.45)) ** 2)
    u.uFade.value = t < 0.5 ? 1 : 1 - ((t - 0.5) / 0.5) ** 2
  }
  return flashes.length > 0
})

// ------------------------------------------------------------------ la pieza elegida: esquinas y medidas
export const selection = { id: null }
const corners = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 }))
const through = new THREE.LineSegments(corners.geometry, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthTest: false }))
corners.visible = through.visible = false
corners.renderOrder = 6
through.renderOrder = 7
corners.layers.set(OVERLAY)
through.layers.set(OVERLAY)
world.add(corners, through)
const labels = [0, 1, 2].map(() => {
  const el = document.createElement("div")
  el.className = "measure is-away"
  layer.append(el)
  return el
})
const chosen = new THREE.Box3(), size = new THREE.Vector3()

function drawSelection() {
  const on = !!selection.id && !chosen.isEmpty()
  corners.visible = through.visible = on
  if (!on) return
  chosen.getSize(size)
  const reach = Math.max(size.x, size.y, size.z) * 0.14, pts = []
  for (let i = 0; i < 8; i++) {
    const c = [i & 1 ? chosen.max.x : chosen.min.x, i & 2 ? chosen.max.y : chosen.min.y, i & 4 ? chosen.max.z : chosen.min.z]
    for (let a = 0; a < 3; a++) {
      const to = [...c]
      to[a] += (i & (1 << a) ? -1 : 1) * Math.min(reach, size.getComponent(a) * 0.35)
      pts.push(...c, ...to)
    }
  }
  corners.geometry.dispose()
  corners.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3))
  corners.geometry.computeBoundingSphere()
}
// Contorno de lo elegido y, más tenue, de lo que hay bajo el ratón. Se dibuja su silueta aparte y de ella sale la línea:
// se ve entera aunque algo la tape, y también la de lo oculto (la herramienta de un corte)
const silhouettes = new THREE.Scene(), mask = new THREE.WebGLRenderTarget(16, 16, { samples: 4, depthBuffer: false })
const flat = [0xff0000, 0x00ff00].map((color) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, transparent: true, depthTest: false, toneMapped: false }))
const outline = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  uniforms: { uMask: { value: mask.texture }, uTexel: { value: new THREE.Vector2() } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader: `varying vec2 vUv; uniform sampler2D uMask; uniform vec2 uTexel;
    void main() {
      vec2 here = min(texture2D(uMask, vUv).rg, 1.), near = vec2(0.), wide = vec2(0.);
      for (int i = 0; i < 16; i++) {
        float a = float(i) * .3926991;
        vec2 o = vec2(cos(a), sin(a)) * uTexel;
        near = max(near, min(texture2D(uMask, vUv + o * 2.2).rg, 1.));
        wide += min(texture2D(uMask, vUv + o * 8.).rg, 1.) / 16.;
      }
      vec2 line = near * (1. - here), glow = wide * (1. - here);
      float chosen = max(line.r, glow.r * .55), under = line.g * .75;
      vec3 c = mix(vec3(1.), mix(vec3(.66, .5, 1.), vec3(.93, .88, 1.), line.r), step(under, chosen));
      gl_FragColor = vec4(c, max(max(chosen, under), here.r * .07));
    }`,
}))
outline.frustumCulled = false
const page = new THREE.Scene()
page.add(outline)
onPaint((renderer, camera) => {
  if (!silhouettes.children.length) return
  const w = canvas.width, h = canvas.height
  if (mask.width !== w || mask.height !== h) mask.setSize(w, h)
  outline.material.uniforms.uTexel.value.set(devicePixelRatio / w, devicePixelRatio / h)
  renderer.setRenderTarget(mask)
  renderer.clear()
  renderer.render(silhouettes, camera)
  renderer.setRenderTarget(null)
  renderer.autoClear = false
  renderer.render(page, camera)
  renderer.autoClear = true
})
let under = null
/** Pone en la escena de siluetas las piezas de `id` (él y lo que cuelga de él). */
function trace(id, look) {
  const inside = (rec) => rec.id === id || (rec.parent && objects.has(rec.parent) && inside(objects.get(rec.parent).rec)), own = objects.get(id)
  if (!own) return
  for (const e of objects.values()) {
    // Lo oculto solo sale si es justo lo que se señala
    if (!(e.mesh || e.line) || !(e === own || (e.rec.visible && inside(e.rec)))) continue
    const m = e.mesh ? new THREE.Mesh(e.shape.geo, look) : new THREE.Line(e.line.geo, look)
    m.matrixAutoUpdate = false
    if (e.mesh) m.matrix.copy(e.mesh.matrix)
    silhouettes.add(m)
  }
}
function drawOutline() {
  silhouettes.clear()
  if (selection.id) trace(selection.id, flat[0])
  if (under && under !== selection.id) trace(under, flat[1])
  wake()
}
/** Señala una pieza sin elegirla: la que hay bajo el ratón, en la escena o en la lista. */
export function hover(id) {
  if (id === under) return
  under = id && objects.has(id) ? id : null
  drawOutline()
  bus.emit("hover", under)
}

/** Elige una pieza (o ninguna): la cámara la encuadra y salen sus medidas. */
export function select(id, { frame = true } = {}) {
  selection.id = id && objects.has(id) ? id : null
  refreshSelection()
  if (frame) pin(selection.id ? chosen : null)
  bus.emit("select", selection.id)
  wake()
}
/** La pieza elegida puede haber cambiado de forma o ya no estar. */
export function refreshSelection() {
  if (selection.id && !objects.has(selection.id)) return select(null)
  chosen.makeEmpty()
  if (selection.id) chosen.copy(boxOf(selection.id))
  if (under && !objects.has(under)) under = null
  drawSelection()
  if (selection.id || under || silhouettes.children.length) drawOutline()
}
bus.on("model", refreshSelection)
export const chosenSize = () => (chosen.isEmpty() ? null : chosen.getSize(new THREE.Vector3()).toArray())

afterFrame(() => {
  const on = corners.visible, used = []
  // Si en pantalla es pequeña, las tres medidas juntas debajo: sueltas se pisan
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  if (on) for (let i = 0; i < 8; i++) {
    const at = project(i & 1 ? chosen.max.x : chosen.min.x, i & 2 ? chosen.max.y : chosen.min.y, i & 4 ? chosen.max.z : chosen.min.z)
    if (at) [x0, x1, y0, y1] = [Math.min(x0, at[0]), Math.max(x1, at[0]), Math.min(y0, at[1]), Math.max(y1, at[1])]
  }
  if (on && Math.max(x1 - x0, y1 - y0) < 130) {
    labels.forEach((el, a) => el.classList.toggle("is-away", a > 0))
    labels[0].textContent = dims(size.toArray())
    labels[0].style.transform = `translate(${((x0 + x1) / 2).toFixed(1)}px, ${(y1 + 20).toFixed(1)}px) translate(-50%, -50%)`
    return
  }
  // Cada medida, en la arista de su eje que queda más abajo (la altura, en la que queda más a la derecha)
  for (let a = 2; a >= 0; a--) {
    let best = null
    if (on && size.getComponent(a) > 0) for (let i = 0; i < 4; i++) {
      const m = [0, 0, 0], [b, c] = [(a + 1) % 3, (a + 2) % 3]
      m[a] = (chosen.min.getComponent(a) + chosen.max.getComponent(a)) / 2
      m[b] = i & 1 ? chosen.max.getComponent(b) : chosen.min.getComponent(b)
      m[c] = i & 2 ? chosen.max.getComponent(c) : chosen.min.getComponent(c)
      const at = project(...m), worth = at && (a === 2 ? at[0] : at[1])
      if (at && (!best || worth > best.worth)) best = { at, worth }
    }
    labels[a].classList.toggle("is-away", !best)
    if (!best) continue
    // El centro del rótulo; si pisa a otro, baja hasta que quepa
    let [x, y] = best.at
    if (a === 2) x += 44
    else y += 22
    while (used.some(([u, v]) => Math.abs(u - x) < 76 && Math.abs(v - y) < 25)) y += 26
    used.push([x, y])
    labels[a].textContent = length(size.getComponent(a))
    labels[a].style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`
  }
})
