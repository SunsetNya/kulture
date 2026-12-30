// La vista con la luz de verdad: lo que saldría en el render, desde donde se está mirando. Lo calcula el motor, y entre una imagen suya y la siguiente
// la última se proyecta sobre la escena desde el sitio nuevo: al girar va tan suave como el dibujo rápido, y al parar se afina sola.

import * as THREE from "three"
import { $, bus, memory } from "./dom.js"
import { filmState } from "./film.js"
import { objects } from "./model.js"
import { at } from "./place.js"
import { session } from "./session.js"
import { afterFrame, camera, following, gaze, ground, OVERLAY, renderer, scene, setPainter, steady, wake } from "./stage.js"

const canvas = $("canvas"), button = $("t-real")
/** Lo que se quiere tardar en cada imagen mientras se mueve la vista, en segundos, y cuánto más de lo que se ve se pide: al girar asoma el borde. */
const PACE = 0.09, OVER = 1.12
let on = memory.get("real", true), wire = false
/** `null`: no se sabe. Un motor de antes no sabe hacerlo. */
let able = null
/** Puntos de ancho mientras se mueve: se ajusta a lo que tarde esta escena en este ordenador. */
let wide = 560, slow = false, sent = 0

// ------------------------------------------------------------------ la última imagen, puesta sobre la escena
const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1)
const depth = new THREE.WebGLRenderTarget(4, 4, { depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType), samples: 0 })
const only = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide })
const glass = new THREE.ShaderMaterial({
  toneMapped: false, depthFunc: THREE.AlwaysDepth,
  uniforms: { uShot: { value: blank }, uDepth: { value: depth.depthTexture }, uBack: { value: new THREE.Matrix4() }, uThen: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() }, uFloor: { value: 0 }, uStill: { value: 0 }, uFar: { value: 1 } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader: `
    varying vec2 vUv;
    uniform sampler2D uShot, uDepth;
    uniform mat4 uBack, uThen;
    uniform vec3 uEye;
    uniform float uFloor, uStill, uFar;
    const vec3 NIGHT = vec3(.075, .06, .125);
    void main() {
      float z = texture2D(uDepth, vUv).r;
      vec2 at = vUv;
      if (uStill < .5) {
        vec4 w = uBack * vec4(vUv * 2. - 1., min(z, .999999) * 2. - 1., 1.);
        vec3 p = w.xyz / w.w;
        if (z >= .999999) {
          // Detrás no hay nada: el suelo, si se mira hacia él, o lo que esté muy lejos
          vec3 d = normalize(p - uEye);
          float t = (uFloor - uEye.z) / d.z;
          p = uEye + d * (t > 0. && t < uFar ? t : uFar);
        }
        vec4 c = uThen * vec4(p, 1.);
        at = clamp(c.xy / max(c.w, 1e-6) * .5 + .5, 0., 1.);
      }
      vec4 s = texture2D(uShot, vec2(at.x, 1. - at.y));
      gl_FragColor = vec4(mix(NIGHT, s.rgb, s.a), 1.);
      gl_FragDepth = z;
    }`,
})
const sheet = new THREE.Scene(), flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glass)
quad.frustumCulled = false
sheet.add(quad)
/** { texture, then, key }: la imagen, con qué mirada se hizo y si es justo lo de ahora. */
let shot = null
const size = new THREE.Vector2(), now = new THREE.Matrix4()

setPainter(() => {
  if (!shot || !active()) return false
  const u = glass.uniforms
  u.uShot.value = shot.texture
  u.uStill.value = shot.key === key() && !shot.over ? 1 : 0
  now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  u.uBack.value.copy(now).invert()
  u.uThen.value.copy(shot.then)
  u.uEye.value.copy(camera.position)
  u.uFloor.value = ground.position.z
  u.uFar.value = camera.far * 0.5
  renderer.getDrawingBufferSize(size)
  if (depth.width !== size.x || depth.height !== size.y) depth.setSize(size.x, size.y)
  // A qué distancia está cada punto: sin colores ni sombras, que esos los trae la imagen
  const { mask } = camera.layers, shadows = renderer.shadowMap.enabled, { autoClear } = renderer
  ground.visible = renderer.shadowMap.enabled = false
  scene.overrideMaterial = only
  camera.layers.set(0)
  renderer.setRenderTarget(depth)
  renderer.render(scene, camera)
  renderer.setRenderTarget(null)
  scene.overrideMaterial = null
  renderer.render(sheet, flat)
  // Encima, lo que se dibuja sobre el modelo: huesos, medidas
  renderer.autoClear = false
  camera.layers.set(OVERLAY)
  renderer.render(scene, camera)
  Object.assign(renderer, { autoClear })
  camera.layers.mask = mask
  renderer.shadowMap.enabled = shadows
  ground.visible = true
  return true
})

// ------------------------------------------------------------------ pedir la siguiente
let version = 0, broken = -1, last = "", moved = 0, asked = null, timer = 0
const moving = () => filmState().playing || session.playing || session.opening
const active = () => on && able !== false && broken !== version && !wire && !moving() && objects.size > 0 && session.loaded && session.online
const key = () => `${version} ${canvas.clientWidth} ${canvas.clientHeight} ${[...camera.position, ...camera.quaternion, camera.fov].map((v) => v.toFixed(6))} ${camera.view.offsetX.toFixed(1)} ${camera.view.offsetY.toFixed(1)}`
/** Qué escena es: la de ahora, un paso de antes o un proyecto guardado. */
function which() {
  if (session.mode === "project") return `&file=${encodeURIComponent(session.project.file)}`
  if (session.mode === "replay") return `&seq=${session.history[session.index]?.seq}&doc=${session.doc}`
  return ""
}

/** `how`: "quick" mientras se mueve; "clean" al parar; "fine", la definitiva. */
async function ask(how) {
  const W = canvas.clientWidth, H = canvas.clientHeight, over = how === "quick" ? OVER : 1, dpr = Math.min(devicePixelRatio, 2)
  const w = Math.round(how === "quick" ? Math.min(W, wide) : how === "clean" ? W : Math.min(W * dpr, Math.sqrt((3.1e6 * W) / H))), k = w / W, h = Math.round(H * k)
  const { eye, aim, tan, shift } = gaze(), mine = (asked = { key: key(), how, cut: new AbortController() })
  const then = new THREE.Matrix4().makeScale(1 / over, 1 / over, 1).multiply(now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), film = filmState()
  const q = `eye=${eye.join()}&aim=${aim.join()}&tan=${tan * over}&size=${w},${h}&shift=${((shift[0] * k) / over).toFixed(2)},${((shift[1] * k) / over).toFixed(2)}&samples=${how === "quick" ? 8 : how === "clean" ? 16 : 64}${film.on ? `&time=${film.t}` : ""}${which()}`
  const t0 = performance.now()
  try {
    const r = await fetch(at(`/api/live?${q}`), { signal: mine.cut.signal })
    if (r.status === 409) return void (asked === mine && ((asked = null), again(how === "quick" ? 120 : 1200)))
    if (!r.ok || !r.headers.has("X-Kulture-Size")) {
      // Un motor de antes no sabe, y sin tarjeta gráfica no se puede. Si lo que falla es esta escena, el dibujo rápido hasta que cambie
      const why = await r.json().catch(() => null)
      if (asked !== mine) return
      if (r.status === 404 || why?.error?.code === "unsupported") able = false
      else broken = version
      drop()
      told()
      return void wake()
    }
    const data = new Uint8Array(await r.arrayBuffer())
    if (asked !== mine) return
    able = true
    const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
    texture.magFilter = texture.minFilter = THREE.LinearFilter
    texture.needsUpdate = true
    shot?.texture.dispose()
    shot = { texture, then, key: mine.key, over: over > 1, how }
    const took = (performance.now() - t0) / 1000
    if (how === "quick") {
      wide = Math.round(Math.min(1100, Math.max(360, wide * Math.min(1.25, Math.max(0.7, Math.sqrt(PACE / took))))))
      slow = took > 0.6
    }
    asked = null
    wake()
    next()
  } catch (e) {
    if (asked === mine) asked = null
    if (e.name !== "AbortError") again(1500)
  }
}
const again = (ms) => {
  clearTimeout(timer)
  timer = setTimeout(next, ms)
}
function next() {
  clearTimeout(timer)
  if (!active() || document.hidden) return
  const k = key(), still = performance.now() - moved
  if (asked) {
    // Lo que se está afinando ya no es lo que se mira
    if (asked.key === k || asked.how === "quick") return
    asked.cut.abort()
    asked = null
  }
  if (shot?.key === k) {
    if (shot.how === "fine") return
    if (shot.how === "clean") return still > 500 ? void ask("fine") : again(510 - still)
    return void ask("clean")
  }
  // Una escena pesada no da para ir pidiendo por el camino: se espera a que la vista pare
  if (slow && still < 160) return again(170 - still)
  // Si la vista va sola detrás de la IA, con menos basta: la tarjeta es también para sus renders
  const spare = following() ? 220 - (performance.now() - sent) : 0
  if (spare > 0) return again(spare)
  sent = performance.now()
  void ask(slow ? "clean" : "quick")
}
afterFrame(() => {
  if (!active()) return
  const k = key()
  if (k === last) return
  last = k
  moved = performance.now()
  next()
})
/** Lo que hay es otra cosa: la imagen de antes ya no vale. */
function changed() {
  version++
  if (active()) wake()
}
for (const type of ["scene", "model"]) bus.on(type, changed)
addEventListener("visibilitychange", () => !document.hidden && next())
bus.on("wire", (yes) => {
  wire = yes
  wake()
})
function drop() {
  asked?.cut.abort()
  asked = null
  shot?.texture.dispose()
  shot = null
}
const seen = { engine: 0, doc: 0, view: "" }
bus.on("session", () => {
  const view = `${session.mode} ${session.project?.file ?? ""} ${session.mode === "replay" ? session.index : ""}`
  if (seen.engine === session.engine && seen.doc === session.doc && seen.view === view) return
  if (seen.engine !== session.engine) able = null
  // La imagen es de otra escena: puesta encima de esta sería un disparate
  drop()
  Object.assign(seen, { engine: session.engine, doc: session.doc, view })
  told()
  changed()
})

function told() {
  // Con esta luz la vista se queda quieta y se afina, en vez de balancearse: si no, la tarjeta no pararía
  steady(on && able !== false)
  button.setAttribute("aria-pressed", String(on && able !== false))
  button.disabled = able === false
}
button.addEventListener("click", () => {
  on = !on
  memory.set("real", on)
  told()
  wake()
  next()
})
told()
