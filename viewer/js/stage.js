// El escenario: lienzo, luces, suelo y cámara. Solo se dibuja cuando algo cambia (`wake`): con la escena quieta, la tarjeta
// gráfica queda libre para los renders de las IAs.

import * as THREE from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js"
import { $, bus, calm } from "./dom.js"

THREE.Object3D.DEFAULT_UP.set(0, 0, 1) // Z arriba, como el motor

const canvas = $("canvas")
// La curva AgX de three con el mismo acabado que el render (AGX_CONTRAST de src/render/tone.ts): contraste 1.25
// alrededor del gris medio
{
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment, start = chunk.indexOf("vec3 AgXToneMapping(")
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.slice(0, start) +
    chunk.slice(start).replace("color = clamp( color, 0.0, 1.0 );", "color = clamp( 0.606061 + ( color - 0.606061 ) * 1.25, 0.0, 1.0 );")
}
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.AgXToneMapping // la misma curva que el render por defecto (src/render/post.ts)
renderer.toneMappingExposure = 1.05
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
renderer.shadowMap.autoUpdate = false // no dependen de la cámara: solo se rehacen cuando cambia lo que hay (`stir`)

export const scene = new THREE.Scene()
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture
scene.environmentIntensity = 0.45

const FOV = 34
export const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 2000)
camera.position.set(2.6, -4.2, 2.4)
/** Capa de lo que se dibuja encima del modelo (huesos, medidas): el suelo no la refleja. */
export const OVERLAY = 1
camera.layers.enable(OVERLAY)
export const controls = new OrbitControls(camera, canvas)
controls.target.set(0, 0, 0.5)
controls.enableDamping = true
controls.dampingFactor = 0.09

/** Aquí va el modelo. */
export const world = new THREE.Group()
scene.add(world)

// ------------------------------------------------------------------ luces
scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x2c2838, 0.35))
const key = new THREE.DirectionalLight(0xfff4e6, 3.8)
key.castShadow = true
key.shadow.mapSize.set(2048, 2048)
key.shadow.bias = -0.0004
key.shadow.normalBias = 0.02
key.shadow.radius = 5
const fill = new THREE.DirectionalLight(0xa9bcff, 0.5)
// Un contraluz tenue del color de la sala: separa la pieza del fondo oscuro
const rim = new THREE.DirectionalLight(0x9f86ff, 0.85)
scene.add(key, key.target, fill, fill.target, rim, rim.target)

// ------------------------------------------------------------------ suelo: oscuro y pulido, con una cuadrícula que se pierde a lo lejos
const ground = new THREE.Group()
/** Lo que el suelo refleja: la escena vista desde debajo de él. Más pequeña que la pantalla, que sale desenfocada. */
const mirror = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 })
mirror.depthTexture = new THREE.DepthTexture(16, 16)
const below = new THREE.PerspectiveCamera()
const grid = new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, premultipliedAlpha: true,
    uniforms: {
      uCenter: { value: new THREE.Vector2() }, uSize: { value: 1 }, uCell: { value: 0.1 }, uZ: { value: 0 }, uLine: { value: new THREE.Color("#9d8ae6") }, uGlow: { value: new THREE.Color("#5b46a8") },
      uMirror: { value: mirror.texture }, uDepth: { value: mirror.depthTexture }, uShine: { value: 0 }, uTo: { value: new THREE.Matrix4() }, uFrom: { value: new THREE.Matrix4() }, uTexel: { value: new THREE.Vector2() },
    },
    vertexShader: "varying vec3 vP; void main() { vec4 w = modelMatrix * vec4(position, 1.); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `
      varying vec3 vP; uniform vec2 uCenter, uTexel; uniform float uSize, uCell, uShine, uZ; uniform vec3 uLine, uGlow; uniform sampler2D uMirror, uDepth; uniform mat4 uTo, uFrom;
      // Líneas de un píxel a cualquier distancia; donde ya no se distinguen, se apagan en vez de parpadear
      float lines(float cell) {
        vec2 q = vP.xy / cell, w = max(fwidth(q), 1e-6), g = abs(fract(q - .5) - .5) / w;
        return (1. - min(min(g.x, g.y), 1.)) * clamp(1.4 - 3. * max(w.x, w.y), 0., 1.);
      }
      // A qué altura está lo que se refleja en un punto; lo que no refleja nada, muy alto
      float height(vec2 uv) {
        float d = texture2D(uDepth, uv).r;
        if (d >= 1.) return 1e6;
        vec4 p = uFrom * vec4(vec3(uv, d) * 2. - 1., 1.);
        return max(0., p.z / p.w - uZ);
      }
      vec3 reflection() {
        vec4 q = uTo * vec4(vP, 1.);
        vec2 uv = q.xy / q.w * .5 + .5, wide = uTexel * 6.;
        float h = min(height(uv), min(min(height(uv + vec2(wide.x, 0.)), height(uv - vec2(wide.x, 0.))), min(height(uv + vec2(0., wide.y)), height(uv - vec2(0., wide.y))))) / uSize;
        // Nítido donde se apoya y cada vez más borroso y débil hacia arriba, como un suelo pulido pero no perfecto
        float blur = clamp(1.2 + 3. * h, 1.2, 4.6);
        vec3 c = vec3(0.);
        for (int i = 0; i < 9; i++) {
          vec2 o = vec2(float(i % 3) - 1., float(i / 3) - 1.) * exp2(blur) * .6 * uTexel;
          vec4 s = textureLod(uMirror, uv + o, blur);
          c += s.rgb;
        }
        vec2 edge = smoothstep(vec2(0.), vec2(.06), uv) * smoothstep(vec2(0.), vec2(.06), 1. - uv);
        return c / 9. * exp(-h * 1.5) * edge.x * edge.y;
      }
      void main() {
        float d = length(vP.xy - uCenter) / uSize, far = exp(-d * d * .04);
        float line = max(lines(uCell) * .13, lines(uCell * 5.) * .34) * far * (.4 + .6 * exp(-d * d * .35));
        float pool = exp(-d * d * .5) * .24 + exp(-d * d * .07) * .09;
        float a = line + pool * (1. - line);
        vec3 c = linearToOutputTexel(vec4(mix(uGlow, uLine, line / max(a, 1e-4)), 1.)).rgb * a;
        if (uShine > 0.) {
          float up = abs(normalize(cameraPosition - vP).z);
          vec3 r = reflection() * uShine * (.2 + .55 * pow(1. - up, 3.));
          #ifdef TONE_MAPPING
            r = toneMapping(r);
          #endif
          c += linearToOutputTexel(vec4(r, 1.)).rgb * .82;
        }
        gl_FragColor = vec4(c, a);
      }`,
  }),
)
grid.renderOrder = -10 // la primera y sin ocupar profundidad: cualquier cosa la tapa, también un suelo a ras de cero
const shade = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShadowMaterial({ color: 0x05030c, opacity: 0.6, polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 }))
shade.receiveShadow = true
shade.renderOrder = -9
ground.add(grid, shade)
scene.add(ground)

/** Con escenas enormes, dibujarlas dos veces se nota al girar: sin reflejo. */
const MIRROR_TRIANGLES = 1.5e6
const eyeDown = new THREE.Vector3(), aim = new THREE.Vector3()
/** Dibuja la escena vista desde debajo del suelo, para que este la refleje. */
function drawMirror() {
  const u = grid.material.uniforms, z = ground.position.z
  camera.updateMatrixWorld()
  const ok = !sceneBox.isEmpty() && camera.position.z > z && renderer.info.render.triangles < MIRROR_TRIANGLES
  u.uShine.value = ok ? 1 : 0
  if (!ok) return
  const w = Math.max(16, canvas.width >> 1), h = Math.max(16, canvas.height >> 1)
  if (mirror.width !== w || mirror.height !== h) mirror.setSize(w, h)
  camera.getWorldDirection(aim)
  below.position.set(camera.position.x, camera.position.y, 2 * z - camera.position.z)
  below.up.set(0, 1, 0).applyQuaternion(camera.quaternion)
  below.up.z *= -1
  below.lookAt(eyeDown.set(below.position.x + aim.x, below.position.y + aim.y, below.position.z - aim.z))
  below.updateMatrixWorld()
  below.projectionMatrix.copy(camera.projectionMatrix)
  below.projectionMatrix.elements[8] *= -1 // la cámara de abajo ve la escena al revés de izquierda a derecha: su descentrado también
  below.projectionMatrixInverse.copy(below.projectionMatrix).invert()
  u.uZ.value = z
  u.uTexel.value.set(1 / w, 1 / h)
  u.uTo.value.multiplyMatrices(below.projectionMatrix, below.matrixWorldInverse)
  u.uFrom.value.copy(u.uTo.value).invert()
  ground.visible = false
  renderer.setRenderTarget(mirror)
  renderer.clear()
  renderer.render(scene, below)
  renderer.setRenderTarget(null)
  ground.visible = true
}
/** `fn()` justo antes de cada dibujo, también el de las vistas previas. */
export const onDraw = (fn) => void ready.push(fn)
const ready = []
function draw() {
  for (const fn of ready) fn()
  drawMirror()
  renderer.render(scene, camera)
}

// ------------------------------------------------------------------ dibujar solo cuando hace falta
const before = [], after = [], paint = []
let raf = 0, last = 0, awake = 0, dirty = false
/** Pide un dibujo y, si se dice, que siga dibujando `ms` más. */
export function wake(ms = 0) {
  dirty = true
  awake = Math.max(awake, performance.now() + ms)
  if (!raf) {
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }
}
/** Ha cambiado lo que hay, no solo desde dónde se mira: además de dibujar, se rehacen las sombras. */
export function stir(ms = 0) {
  renderer.shadowMap.needsUpdate = true
  wake(ms)
}
canvas.addEventListener("webglcontextrestored", () => stir())
/** `fn(now, dt)` antes de cada dibujo; si devuelve true, hace falta otro más. */
export const onFrame = (fn) => void before.push(fn)
/** `fn(renderer, camera)` encima del dibujo, en el mismo lienzo (contornos). */
export const onPaint = (fn) => void paint.push(fn)
/** `fn(now)` justo después de dibujar (los rótulos que siguen a la escena). */
export const afterFrame = (fn) => void after.push(fn)

function frame(now) {
  const dt = Math.min(0.1, Math.max(0, now - last) / 1000)
  last = now
  let more = now < awake
  for (const fn of before) more = fn(now, dt) || more
  more = moveCamera(now, dt) || more
  if (dirty || more) {
    dirty = false
    draw()
    for (const fn of paint) fn(renderer, camera)
    for (const fn of after) fn(now)
  }
  raf = more || dirty ? requestAnimationFrame(frame) : 0
}

/** Una foto pequeña de lo que se ve, para las vistas previas de la línea de tiempo. */
export function snapshot(w, h) {
  draw()
  const c = document.createElement("canvas"), g = c.getContext("2d"), W = canvas.width, H = canvas.height, k = Math.min((free.w * canvas.width) / canvas.clientWidth / w, (free.h * canvas.height) / canvas.clientHeight / h)
  c.width = w
  c.height = h
  const px = canvas.width / canvas.clientWidth, cx = (free.x + free.w / 2) * px, cy = (free.y + free.h / 2) * px
  g.fillStyle = "#1b1530"
  g.fillRect(0, 0, w, h)
  if (k > 0) g.drawImage(canvas, Math.max(0, Math.min(W - w * k, cx - (w * k) / 2)), Math.max(0, Math.min(H - h * k, cy - (h * k) / 2)), w * k, h * k, 0, 0, w, h)
  return new Promise((ok) => c.toBlob((b) => ok(b && URL.createObjectURL(b)), "image/jpeg", 0.78))
}

// ------------------------------------------------------------------ cámara
/** Caja de todo lo que se ve. La pone el modelo cada vez que cambia. */
export const sceneBox = new THREE.Box3()
const rig = { follow: true, zoom: 1, touched: -1e9, wheel: -1e9, held: false, orbit: 0, sway: 0, turn: null, view: "persp", pinned: null, work: null, through: null, fresh: true }
/** Parte de la ventana que dejan libre los paneles, en píxeles. El modelo se centra en ella. */
export const free = { x: 0, y: 0, w: 1, h: 1 }
const offset = { x: 0, y: 0 }
/** Radianes a cada lado, y radianes por segundo al pasar por el centro. */
const SWAY = { angle: 0.62, speed: 0.085 }
const DIRS = { persp: [0.52, -0.78, 0.34], front: [0, -1, 0.0001], right: [1, 0, 0.0001], top: [0, -0.0001, 1] }

const dir = new THREE.Vector3(), toGoal = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), corner = new THREE.Vector3(), middle = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1)

/** Desde dónde se ve entera una caja mirando hacia `d`: el centro y la distancia justa para que quepa en el hueco libre. */
function fit(box, d) {
  box.getCenter(middle)
  side.crossVectors(Z, d)
  if (side.lengthSq() < 1e-8) side.set(1, 0, 0)
  side.normalize()
  up.crossVectors(d, side)
  const H = Math.max(1, canvas.clientHeight), t = Math.tan((camera.fov * Math.PI) / 360) * 0.97, tx = (t * free.w) / H, ty = (t * free.h) / H
  let dist = 0.02
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(middle)
    const z = corner.dot(d)
    dist = Math.max(dist, z + Math.abs(corner.dot(side)) / tx, z + Math.abs(corner.dot(up)) / ty)
  }
  return dist
}

const wanted = new THREE.Box3()
/** Lo que hay que encuadrar ahora: la pieza elegida, donde trabaja una IA (con su alrededor) o la escena entera. */
function subject(now) {
  if (rig.pinned) return rig.pinned
  if (rig.work && now < rig.work.until && !rig.work.box.isEmpty()) {
    const whole = sceneBox.getSize(corner).length(), part = rig.work.box.getSize(middle).length()
    // Nunca tan cerca que no se sepa qué parte es
    return wanted.copy(rig.work.box).expandByScalar(Math.max(0, whole * 0.42 - part) / 2).intersect(sceneBox.isEmpty() ? rig.work.box : sceneBox)
  }
  return sceneBox
}

const smooth = (t) => (t < 0.5 ? 8 * t ** 4 : 1 - 8 * (1 - t) ** 4) // sale y llega despacio
function place(target, d, dist) {
  controls.target.copy(target)
  camera.position.copy(target).addScaledVector(d, dist)
}

function moveCamera(now, dt) {
  let moving = false
  // El hueco libre cambia al abrir y cerrar paneles: el centro se desliza hasta el nuevo
  const ox = free.x + free.w / 2 - canvas.clientWidth / 2, oy = free.y + free.h / 2 - canvas.clientHeight / 2, ks = calm.matches ? 1 : 1 - Math.exp(-dt / 0.16)
  if (Math.abs(ox - offset.x) + Math.abs(oy - offset.y) > 0.3) {
    offset.x += (ox - offset.x) * ks
    offset.y += (oy - offset.y) * ks
    moving = true
  }
  camera.setViewOffset(canvas.clientWidth, canvas.clientHeight, -offset.x, -offset.y, canvas.clientWidth, canvas.clientHeight)

  dir.copy(camera.position).sub(controls.target)
  let dist = dir.length() || 1
  dir.divideScalar(dist)
  const box = subject(now), has = !box.isEmpty()
  if (rig.turn) {
    const { from, to, fromTarget, fromDist, t0, ms } = rig.turn, t = Math.min(1, (now - t0) / ms), k = smooth(t)
    // Gira alrededor de la pieza en vez de ir en línea recta, que la atravesaría
    const angle = from.angleTo(to), s = Math.sin(angle)
    dir.copy(from)
    if (s > 1e-4) dir.multiplyScalar(Math.sin((1 - k) * angle) / s).addScaledVector(to, Math.sin(k * angle) / s).normalize()
    else dir.lerp(to, k).normalize()
    const goal = has ? fit(box, dir) * rig.zoom : fromDist
    if (has) box.getCenter(toGoal)
    else toGoal.copy(fromTarget)
    place(corner.lerpVectors(fromTarget, toGoal, k), dir, Math.exp(Math.log(fromDist) * (1 - k) + Math.log(goal) * k))
    if (t >= 1) rig.turn = null
    moving = true
  } else if ((rig.follow || rig.pinned || rig.fresh) && !rig.through && has && !rig.held) {
    const goal = fit(box, dir)
    if (rig.fresh) {
      // Lo primero que se ve de un modelo ya sale encuadrado (también si no se sigue a nadie), con un último paso hacia él
      rig.fresh = false
      rig.zoom = rig.follow ? rig.zoom : 1
      box.getCenter(controls.target)
      place(controls.target, dir, (dist = goal * rig.zoom * (calm.matches || !rig.follow ? 1 : 1.14)))
    }
    // La rueda acerca o aleja sin dejar de seguir: se recuerda cuánto
    if (now - rig.wheel < 260) rig.zoom = Math.min(6, Math.max(0.08, dist / goal))
    else {
      box.getCenter(toGoal)
      const k = calm.matches ? 1 : 1 - Math.exp(-dt / 0.42), aim = goal * rig.zoom
      const left = controls.target.distanceTo(toGoal) / aim + Math.abs(Math.log(dist / aim))
      controls.target.lerp(toGoal, k)
      dist = Math.exp(Math.log(dist) + Math.log(aim / dist) * k)
      // Vaivén lento mientras alguien trabaja: enseña el volumen sin perder de vista el frente. Se para solo
      const busy = rig.follow && !rig.pinned && rig.view === "persp" && rig.work && now < rig.work.until + 4000 && now - rig.touched > 5000 && !calm.matches
      if (busy) rig.sway += dt
      const spin = busy ? SWAY.speed * Math.cos((rig.sway * SWAY.speed) / SWAY.angle) : 0
      rig.orbit += (spin - rig.orbit) * (1 - Math.exp(-dt / 1.1))
      // Se para del todo solo al terminar: al arrancar, en una pantalla de 165 Hz cada paso es minúsculo
      if (!busy && Math.abs(rig.orbit) < 1e-3) rig.orbit = 0
      else dir.applyAxisAngle(Z, rig.orbit * dt)
      place(controls.target, dir, dist)
      moving = moving || left > 2e-4 || rig.orbit !== 0 || !!(rig.work && now < rig.work.until)
    }
  }
  camera.near = Math.max(1e-4, dist / 300)
  camera.far = dist * 60 + 50
  return controls.update() || moving
}

/** Pone la cámara en una de las vistas con nombre, girando alrededor del modelo. */
export function setView(name) {
  rig.through = null
  camera.fov = FOV
  rig.view = name
  rig.zoom = 1
  rig.orbit = rig.sway = 0
  turnTo(new THREE.Vector3(...DIRS[name]).normalize())
  bus.emit("view", name)
}
function turnTo(to) {
  const from = camera.position.clone().sub(controls.target), fromDist = from.length() || 1
  rig.turn = { from: from.divideScalar(fromDist), to, fromTarget: controls.target.clone(), fromDist, t0: performance.now(), ms: calm.matches ? 1 : 760 }
  wake()
}

/** Mira por una cámara de la escena: el mismo encuadre que saldrá en el render. `rec`: su registro. */
export function lookThrough(rec, aspect) {
  const m = new THREE.Matrix4().fromArray(rec.matrix), eye = new THREE.Vector3().setFromMatrixPosition(m), ahead = new THREE.Vector3(0, 0, -1).transformDirection(m)
  const reach = sceneBox.isEmpty() ? 1 : Math.max(0.05, sceneBox.getCenter(new THREE.Vector3()).sub(eye).dot(ahead))
  // Sensor de 36 mm sobre el lado mayor (lensTangents, en src/core/scene.ts). El cuadro del render cabe entero en el hueco libre
  // Una cámara sin perspectiva se imita con un teleobjetivo enorme, muy lejos
  const flat = rec.camera.ortho, far = 60, wide = flat ? 1 / (2 * far) : 18 / (rec.camera.lens ?? 50), tx = wide * Math.min(1, aspect), ty = wide / Math.max(1, aspect), H = canvas.clientHeight
  camera.fov = (Math.atan(Math.max(ty * (H / free.h), tx * (H / free.w))) * 360) / Math.PI
  rig.turn = null
  rig.through = rec.id
  rig.view = "camera"
  controls.target.copy(eye).addScaledVector(ahead, reach)
  camera.position.copy(eye)
  if (flat) camera.position.copy(controls.target).addScaledVector(ahead, -flat * far)
  bus.emit("view", "camera")
  wake()
}

export function setFollow(on) {
  rig.follow = on
  if (on) {
    rig.zoom = 1
    rig.pinned = null
    if (rig.through) setView("persp")
  }
  bus.emit("follow", on)
  wake()
}
export const following = () => rig.follow
export const currentView = () => rig.view

/** Encuadra una pieza hasta que se suelte (null). */
export function pin(box) {
  if (rig.through) {
    rig.through = null
    camera.fov = FOV
    rig.view = ""
    bus.emit("view", "")
  }
  rig.pinned = box && !box.isEmpty() ? box.clone().expandByScalar(box.getSize(corner).length() * 0.22) : null
  rig.zoom = 1
  wake()
}

/** Alguien acaba de trabajar en estas cajas: la cámara se acerca un rato a ellas. */
export function workedOn(boxes, now = performance.now()) {
  const old = rig.work && now < rig.work.until ? rig.work.box : null, box = new THREE.Box3()
  if (old) box.copy(old)
  for (const b of boxes) box.union(b)
  if (!box.isEmpty()) rig.work = { box, until: now + 2600 }
  wake()
}
/** Lo que viene ahora es otro modelo: se olvida dónde se trabajaba y se encuadra de golpe, sin cruzar la sala. */
export function newSubject() {
  rig.work = rig.pinned = rig.turn = rig.through = null
  rig.fresh = true
  rig.orbit = rig.sway = 0
  camera.fov = FOV
  camera.position.copy(controls.target).add(dir.set(...DIRS.persp))
  bus.emit("view", (rig.view = "persp"))
  wake()
}

// ------------------------------------------------------------------ manos de la persona
let targetBefore = null
controls.addEventListener("start", () => {
  rig.held = true
  rig.turn = null
  rig.orbit = rig.sway = 0
  rig.touched = performance.now()
  targetBefore = controls.target.clone()
  $("hint").classList.add("is-gone")
  wake()
})
controls.addEventListener("end", () => {
  rig.held = false
  rig.touched = performance.now()
  // Girar y acercarse no quitan el seguimiento; desplazar la vista, sí: la persona quiere mirar otro sitio
  if (targetBefore && controls.target.distanceTo(targetBefore) > camera.position.distanceTo(controls.target) * 0.004) {
    rig.pinned = null
    if (rig.follow) {
      rig.follow = false
      bus.emit("follow", false)
    }
  } else if (rig.through) {
    rig.through = null
    rig.view = ""
    bus.emit("view", "")
  }
  if (rig.view !== "persp" && rig.view !== "camera") bus.emit("view", (rig.view = ""))
  wake()
})
controls.addEventListener("change", () => wake())
canvas.addEventListener("wheel", () => {
  rig.wheel = rig.touched = performance.now()
  wake(300)
}, { passive: true })

// ------------------------------------------------------------------ tamaño y suelo
/** Los paneles dicen qué hueco dejan. */
export function setFree(x, y, w, h) {
  Object.assign(free, { x, y, w: Math.max(80, w), h: Math.max(80, h) })
  wake()
}
new ResizeObserver(() => {
  const w = canvas.clientWidth, h = canvas.clientHeight
  if (!w || !h) return
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  bus.emit("resize")
  wake()
}).observe(canvas)

/** El lado de un cuadro del suelo, en metros. */
export let cell = 0.1
const tall = new THREE.Vector3()
/** Las luces, las sombras y el suelo se ajustan al tamaño de lo que hay. */
export function fitStage() {
  const empty = sceneBox.isEmpty(), c = empty ? new THREE.Vector3() : sceneBox.getCenter(new THREE.Vector3()), r = empty ? 1 : Math.max(0.01, sceneBox.getSize(tall).length() / 2)
  // Desde la izquierda: la cámara mira de entrada desde la derecha, y así se ven el volumen y las sombras
  key.position.set(c.x - r * 2.1, c.y - r * 1.5, c.z + r * 2.4)
  key.target.position.copy(c)
  const cam = key.shadow.camera
  cam.left = cam.bottom = -r * 1.15
  cam.right = cam.top = r * 1.15
  cam.near = r * 0.05
  cam.far = r * 6
  cam.updateProjectionMatrix()
  key.shadow.normalBias = r * 0.006
  fill.position.set(c.x + r * 2, c.y - r, c.z + r)
  fill.target.position.copy(c)
  rim.position.set(c.x + r * 1.3, c.y + r * 2.2, c.z + r * 1.6)
  rim.target.position.copy(c)
  // El suelo, a cero; si algo baja de ahí, donde apoye
  ground.position.set(c.x, c.y, empty ? 0 : Math.min(0, sceneBox.min.z) - r * 0.0006)
  const flat = empty ? 1 : Math.max(0.02, Math.hypot(tall.x, tall.y) / 2, tall.z * 0.35)
  ground.scale.set(flat * 26, flat * 26, 1)
  const u = grid.material.uniforms
  u.uCenter.value.set(c.x, c.y)
  u.uSize.value = flat * 1.5
  const step = 10 ** Math.floor(Math.log10(flat * 1.6))
  cell = [1, 2, 5, 10].map((k) => k * step * 0.1).find((v) => v >= flat * 0.16) ?? step
  u.uCell.value = cell
  stir()
}
fitStage()
