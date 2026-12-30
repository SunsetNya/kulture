// El escenario: lienzo, luces, suelo y cámara. Solo se dibuja cuando algo cambia (`wake`): con la escena quieta, la tarjeta
// gráfica queda libre para los renders de las IAs.

import * as THREE from "three"
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js"
import { $, bus, calm } from "./dom.js"
import { axes, Hands } from "./hands.js"

THREE.Object3D.DEFAULT_UP.set(0, 0, 1) // Z arriba, como el motor

const canvas = $("canvas")
// La curva AgX entera, la misma que el render (src/render/tone.ts): la de three se salta el tono de los colores puros y los deja apagados
{
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment, start = chunk.indexOf("vec3 AgXToneMapping("), open = chunk.indexOf("{", start)
  let end = open + 1
  for (let deep = 1; deep; end++) deep += chunk[end] === "{" ? 1 : chunk[end] === "}" ? -1 : 0
  THREE.ShaderChunk.tonemapping_pars_fragment = `${chunk.slice(0, start)}
vec3 agxInside( vec3 c, vec3 w ) {
  float lo = min( c.r, min( c.g, c.b ) );
  if ( lo >= 0.0 ) return c;
  float was = 2.0 * dot( c, w ) - lo, now = was - lo;
  return ( c - lo ) * ( now > was && now > 0.0 ? was / now : 1.0 );
}
vec3 AgXToneMapping( vec3 color ) {
  color *= toneMappingExposure;
  vec3 w = vec3( dot( color, vec3( 0.6274, 0.3293, 0.0433 ) ), dot( color, vec3( 0.0691, 0.9195, 0.0113 ) ), dot( color, vec3( 0.0164, 0.088, 0.8956 ) ) );
  vec3 x = vec3( dot( w, vec3( 0.856627153, 0.095121241, 0.048251606 ) ), dot( w, vec3( 0.137318973, 0.761241991, 0.101439036 ) ), dot( w, vec3( 0.111898213, 0.076799419, 0.811302368 ) ) );
  x = clamp( 0.60606061 + log2( max( x, 1e-10 ) / 0.18 ) / 16.5 * 1.2, 0.0, 1.0 );
  vec3 p = exp2( 16.5 * x ), k = mix( vec3( 0.71519829 ), vec3( -0.56567561 ), vec3( lessThan( x, vec3( 0.60606061 ) ) ) ), t = 2.4 * ( x - 0.60606061 ) / k;
  vec3 f = pow( max( k * t / pow( 1.0 + pow( max( t, 0.0 ), vec3( 1.5 ) ), vec3( 0.66666667 ) ) + 0.48943709, 0.0 ), vec3( 2.4 ) );
  float ph = max( p.r, max( p.g, p.b ) ), pl = min( p.r, min( p.g, p.b ) ), fh = max( f.r, max( f.g, f.b ) ), fl = min( f.r, min( f.g, f.b ) );
  if ( ph - pl > 1e-6 * ph && fh - fl > 1e-9 ) f = fl + mix( ( p - pl ) / ( ph - pl ), ( f - fl ) / ( fh - fl ), 0.4 ) * ( fh - fl );
  vec3 o = agxInside( vec3( dot( f, vec3( 1.127100582, -0.110606643, -0.016493939 ) ), dot( f, vec3( -0.141329763, 1.157823702, -0.016493939 ) ), dot( f, vec3( -0.141329763, -0.110606643, 1.251936407 ) ) ), vec3( 0.2627, 0.678, 0.0593 ) );
  return clamp( agxInside( vec3( dot( o, vec3( 1.6605, -0.5876, -0.0728 ) ), dot( o, vec3( -0.1246, 1.1329, -0.0083 ) ), dot( o, vec3( -0.0182, -0.1006, 1.1187 ) ) ), vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 1.0 );
}${chunk.slice(end)}`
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
/** El punto que mira la cámara. */
const target = new THREE.Vector3(0, 0, 0.5)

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
export const ground = new THREE.Group()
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
/** Quien pinta la vista en vez del dibujo rápido (real.js), si puede: entonces devuelve true. */
let painter = () => false
export const setPainter = (fn) => void (painter = fn)
function draw() {
  for (const fn of ready) fn()
  if (painter()) return
  drawMirror()
  renderer.render(scene, camera)
}
/** Lo que se ve ahora, en pequeño: una imagen de `width` puntos de ancho, del centro de la vista. */
export function thumbnail(width = 480) {
  draw()
  const from = renderer.domElement, c = document.createElement("canvas"), k = Math.min(from.width / 16, from.height / 10)
  c.width = width
  c.height = Math.round(width / 1.6)
  c.getContext("2d").drawImage(from, (from.width - 16 * k) / 2, (from.height - 10 * k) / 2, 16 * k, 10 * k, 0, 0, c.width, c.height)
  return c.toDataURL("image/webp", 0.8)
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
const rig = { follow: true, touched: -1e9, orbit: 0, sway: 0, turn: null, view: "persp", pinned: null, work: null, through: null, fresh: true }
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
function place(at, d, dist) {
  target.copy(at)
  camera.position.copy(at).addScaledVector(d, dist)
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

  dir.copy(camera.position).sub(target)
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
    const goal = has ? fit(box, dir) : fromDist
    if (has) box.getCenter(toGoal)
    else toGoal.copy(fromTarget)
    place(corner.lerpVectors(fromTarget, toGoal, k), dir, Math.exp(Math.log(fromDist) * (1 - k) + Math.log(goal) * k))
    if (t >= 1) rig.turn = null
    moving = true
  } else if ((rig.follow || rig.pinned || rig.fresh) && !rig.through && has) {
    const goal = fit(box, dir)
    if (rig.fresh) {
      // Lo primero que se ve de un modelo ya sale encuadrado (también si no se sigue a nadie), con un último paso hacia él
      rig.fresh = false
      box.getCenter(target)
      place(target, dir, (dist = goal * (calm.matches || !rig.follow ? 1 : 1.14)))
    }
    box.getCenter(toGoal)
    const aim = goal, left = target.distanceTo(toGoal) / aim + Math.abs(Math.log(dist / aim))
    // Lo último, menos de medio punto de la pantalla, de una vez: si no, la vista no acaba de pararse nunca
    const k = calm.matches || left < 6e-4 ? 1 : 1 - Math.exp(-dt / 0.42)
    target.lerp(toGoal, k)
    dist = Math.exp(Math.log(dist) + Math.log(aim / dist) * k)
    // Vaivén lento mientras alguien trabaja: enseña el volumen sin perder de vista el frente. Se para solo
    const busy = rig.follow && !rig.steady && !rig.pinned && rig.view === "persp" && rig.work && now < rig.work.until + 4000 && now - rig.touched > 5000 && !calm.matches
    if (busy) rig.sway += dt
    const spin = busy ? SWAY.speed * Math.cos((rig.sway * SWAY.speed) / SWAY.angle) : 0
    rig.orbit += (spin - rig.orbit) * (1 - Math.exp(-dt / 1.1))
    // Se para del todo solo al terminar: al arrancar, en una pantalla de 165 Hz cada paso es minúsculo
    if (!busy && Math.abs(rig.orbit) < 1e-3) rig.orbit = 0
    else dir.applyAxisAngle(Z, rig.orbit * dt)
    place(target, dir, dist)
    moving = moving || left > 2e-4 || rig.orbit !== 0 || !!(rig.work && now < rig.work.until)
  }
  moving = byHand(dt) || moving
  dist = camera.position.distanceTo(target) || 1
  // De cerca, lo del fondo se tiene que seguir viendo
  const far = has ? camera.position.distanceTo(sceneBox.getCenter(corner)) + 3 * sceneBox.getSize(middle).length() : 0
  camera.near = Math.max(1e-4, dist / 150)
  camera.far = Math.max(dist * 60 + 50, far)
  camera.updateProjectionMatrix()
  camera.lookAt(target)
  camera.updateMatrixWorld()
  return moving
}

/** Pone la cámara en una de las vistas con nombre, girando alrededor del modelo. */
export function setView(name) {
  rig.through = null
  camera.fov = FOV
  rig.view = name
  rig.orbit = rig.sway = 0
  turnTo(new THREE.Vector3(...DIRS[name]).normalize())
  bus.emit("view", name)
}
function turnTo(to) {
  const from = camera.position.clone().sub(target), fromDist = from.length() || 1
  rig.turn = { from: from.divideScalar(fromDist), to, fromTarget: target.clone(), fromDist, t0: performance.now(), ms: calm.matches ? 1 : 760 }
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
  target.copy(eye).addScaledVector(ahead, reach)
  camera.position.copy(eye)
  if (flat) camera.position.copy(target).addScaledVector(ahead, -flat * far)
  bus.emit("view", "camera")
  wake()
}

export function setFollow(on) {
  rig.follow = on
  rig.touched = performance.now()
  if (on) {
      rig.pinned = null
    if (rig.through) setView("persp")
  }
  bus.emit("follow", on)
  wake()
}
export const following = () => rig.follow
/** Sin el vaivén de mientras trabajan. */
export const steady = (yes) => void (rig.steady = yes)
/** Desde dónde se mira y cuánto se ve, como lo pide el motor. `shift`: cuánto se aparta el centro, en píxeles de la ventana. */
export const gaze = () => ({ eye: camera.position.toArray(), aim: target.toArray(), tan: Math.tan((camera.fov * Math.PI) / 360), shift: [offset.x, offset.y] })
export const currentView = () => rig.view

/** Encuadra una pieza hasta que se suelte (null). */
export function pin(box, margin = 0.07) {
  if (rig.through) {
    rig.through = null
    camera.fov = FOV
    rig.view = ""
    bus.emit("view", "")
  }
  rig.pinned = box && !box.isEmpty() ? box.clone().expandByScalar(box.getSize(corner).length() * margin) : null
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
  camera.position.copy(target).add(dir.set(...DIRS.persp))
  bus.emit("view", (rig.view = "persp"))
  wake()
}

// ------------------------------------------------------------------ manos de la persona
// Un botón gira, el otro desplaza y la rueda acerca, siempre respecto a lo que hay bajo el ratón. Las letras vuelan por la escena.
const hands = new Hands(), ray = new THREE.Raycaster(), spot = new THREE.Vector2()
/** Qué punto del modelo hay bajo el ratón, o null. Lo pone el modelo, que es quien sabe lo que hay. */
let probe = () => null
export const setProbe = (fn) => void (probe = fn)
const diagonal = () => (sceneBox.isEmpty() ? 1 : Math.max(1e-3, sceneBox.getSize(corner).length()))

/** El punto que se señala: del modelo, del suelo o, si no hay nada, a la distancia de la escena, para no quedarse parado en el vacío. */
function under(x, y) {
  const hit = probe(x, y)
  if (hit) return hit
  camera.updateMatrixWorld()
  ray.setFromCamera(spot.set((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2), camera)
  const { origin: o, direction: d } = ray.ray, size = diagonal(), floor = (ground.position.z - o.z) / d.z
  if (o.z > ground.position.z && floor > 0 && floor < size * 2.5) return ray.ray.at(floor, new THREE.Vector3())
  camera.getWorldDirection(dir)
  const depth = Math.max(sceneBox.isEmpty() ? 0 : sceneBox.getCenter(corner).sub(o).dot(dir), size * 0.25, sceneBox.isEmpty() ? o.distanceTo(target) : 0)
  return ray.ray.at(depth / Math.max(0.2, d.dot(dir)), new THREE.Vector3())
}
/** Alrededor de qué se gira: del modelo, si se ve entero; de cerca, de lo que se ha agarrado. */
function pivotAt(x, y) {
  const whole = rig.pinned ?? sceneBox
  if (!whole.isEmpty()) {
    camera.getWorldDirection(dir).negate()
    if (camera.position.distanceTo(whole.getCenter(toGoal)) > fit(whole, dir) * 0.8) return toGoal.clone()
  }
  return under(x, y)
}

/** Desde que la persona toca la vista, la vista es suya: nadie se la mueve hasta que lo pida. */
function take(turning = false) {
  // Lo que se estaba girando solo se queda donde esté
  rig.turn = rig.pinned = null
  rig.orbit = rig.sway = 0
  if (rig.follow && !sceneBox.isEmpty()) {
    rig.follow = false
    bus.emit("follow", false)
  }
  if (rig.through || (turning && rig.view !== "persp" && rig.view)) {
    rig.through = null
    bus.emit("view", (rig.view = ""))
  }
  $("hint").classList.add("is-gone")
  wake()
}
/** Se mide desde aquí lo que venga después: cuánto se desplaza la vista y cuánto se acerca. */
function grab(at) {
  hands.eye = camera.position.toArray()
  hands.look = target.toArray()
  hands.closest = diagonal() * 2e-4
  hands.farthest = Math.max(diagonal() * 14, 1)
  hands.reach(at.toArray())
  camera.position.fromArray(hands.eye)
  target.fromArray(hands.look)
}
function byHand(dt) {
  if (rig.turn) hands.stop()
  hands.eye = camera.position.toArray()
  hands.look = target.toArray()
  const go = keys.size ? flight(dt) : ((hands.fly = [0, 0, 0]), (flown = 0), false), more = hands.step(dt, calm.matches)
  if (more || go) {
    camera.position.fromArray(hands.eye)
    target.fromArray(hands.look)
  }
  return more || go
}

const RAD = 0.0052 // radianes por píxel: media ventana es media vuelta
const pointers = new Map()
let drag = null
/** El lienzo ocupa la ventana entera. `offsetX` no: con la pantalla ampliada puede venir en otra medida. */
const at = (e) => [e.clientX, e.clientY]
canvas.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse" && pointers.size) return
  pointers.set(e.pointerId, at(e))
  canvas.setPointerCapture(e.pointerId)
  // Con dos dedos se acerca y se desplaza; con uno, o con el botón principal, se gira
  drag = { from: at(e), last: at(e), slide: pointers.size > 1 || e.button > 0 || e.shiftKey, on: false, gap: 0 }
})
canvas.addEventListener("pointermove", (e) => {
  if (!drag || !pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, at(e))
  const all = [...pointers.values()], now = [0, 1].map((k) => all.reduce((s, p) => s + p[k], 0) / all.length)
  if (all.length > 1 && !drag.gap) Object.assign(drag, { gap: Math.hypot(all[0][0] - all[1][0], all[0][1] - all[1][1]), last: now, from: now, on: false, slide: true })
  if (!drag.on) {
    // Un temblor al pulsar no es arrastrar
    if (all.length < 2 && Math.hypot(now[0] - drag.from[0], now[1] - drag.from[1]) < 4) return
    drag.on = true
    drag.point = drag.slide ? under(...drag.from) : pivotAt(...drag.from)
    take(!drag.slide)
    grab(drag.point)
    canvas.classList.add("is-held")
  }
  const dx = now[0] - drag.last[0], dy = now[1] - drag.last[1]
  drag.last = now
  if (keys.size) hands.turn(-dx * RAD * 0.7, -dy * RAD * 0.7, null)
  else if (!drag.slide) hands.turn(-dx * RAD, -dy * RAD, drag.point.toArray())
  else {
    // Lo que se ha agarrado va pegado al ratón
    const { ahead, right, up: high } = axes(camera.position.toArray(), target.toArray()), depth = drag.point.clone().sub(camera.position).dot(corner.fromArray(ahead)), k = (2 * Math.max(hands.closest, depth) * Math.tan((camera.fov * Math.PI) / 360)) / canvas.clientHeight
    hands.slide(right.map((v, i) => (high[i] * dy - v * dx) * k))
    if (all.length > 1) {
      const gap = Math.hypot(all[0][0] - all[1][0], all[0][1] - all[1][1])
      hands.zoom(Math.log(drag.gap / Math.max(1, gap)), drag.point.toArray())
      drag.gap = Math.max(1, gap)
    }
  }
  wake()
})
for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, (e) => {
  pointers.delete(e.pointerId)
  drag = null
  canvas.classList.remove("is-held")
  // Al levantar un dedo de dos, el otro sigue
  for (const p of pointers.values()) drag = { from: p, last: p, slide: false, on: false, gap: 0 }
})
canvas.addEventListener("contextmenu", (e) => e.preventDefault())
// El botón del centro no abre el desplazamiento automático del navegador
canvas.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault())

const wheel = { at: null, x: 0, y: 0, time: -1e9 }
canvas.addEventListener("wheel", (e) => {
  e.preventDefault()
  const now = performance.now(), [x, y] = at(e)
  // Mientras no se mueva el ratón, se sigue yendo al mismo sitio
  if (now - wheel.time > 450 || Math.hypot(x - wheel.x, y - wheel.y) > 6) {
    Object.assign(wheel, { at: under(x, y), x, y })
    take()
    grab(wheel.at)
  }
  wheel.time = now
  // Un paso de rueda acerca una quinta parte. Pellizcar en el panel táctil llega como rueda con Ctrl, en pasos muy pequeños
  const by = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1) * (e.ctrlKey ? 0.011 : 0.0023)
  hands.zoom(Math.max(-0.5, Math.min(0.5, by)), wheel.at.toArray())
  wake()
}, { passive: false })

const KEYS = { KeyD: [1, 0, 0], KeyA: [-1, 0, 0], KeyW: [0, 1, 0], KeyS: [0, -1, 0], KeyE: [0, 0, 1], KeyQ: [0, 0, -1] }
const keys = new Set()
let flown = 0, fast = false
/** Cuanto más tiempo se pulsa, más deprisa; y según el tamaño de lo que hay y lo cerca que se está. */
function flight(dt) {
  flown += dt
  const pace = (0.35 * Math.min(diagonal(), camera.position.distanceTo(target)) + 0.05 * diagonal()) * Math.min(4, 1 + flown * 0.9) * (fast ? 3 : 1)
  hands.fly = [0, 1, 2].map((i) => [...keys].reduce((s, k) => s + KEYS[k][i], 0) * pace)
  return true
}
const writing = (el) => el.matches?.("input:not([type=range], [type=checkbox]), textarea, select")
addEventListener("keydown", (e) => {
  fast = e.shiftKey
  // Por el sitio de la tecla y no por su letra: vale en cualquier teclado
  if (!KEYS[e.code] || e.ctrlKey || e.metaKey || e.altKey || writing(e.target) || document.querySelector("dialog[open]")) return
  e.preventDefault()
  if (!keys.size) take()
  keys.add(e.code)
  wake()
})
addEventListener("keyup", (e) => {
  fast = e.shiftKey
  keys.delete(e.code)
  wake()
})
addEventListener("blur", () => keys.clear())

/** Lleva la vista a una pieza, o a la parte de ella que se ha señalado si ya la llena. `box`: su caja. */
export function goNear(box, x, y) {
  const hit = probe(x, y), gap = hit ? camera.position.distanceTo(hit) : 0
  camera.getWorldDirection(dir).negate()
  take()
  camera.fov = FOV
  if (hit && fit(box, dir) > gap * 0.75) pin(new THREE.Box3().setFromCenterAndSize(hit, corner.setScalar(gap * 0.12)), 0)
  else pin(box)
}
/** Todo a la vista, sin cambiar desde dónde se mira. */
export function goWhole() {
  rig.pinned = rig.through = null
  camera.fov = FOV
  turnTo(camera.getWorldDirection(new THREE.Vector3()).negate())
}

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
