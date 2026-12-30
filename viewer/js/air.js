// Humo, nubes y fuego en el visor: una caja que se cruza rayo a rayo por la misma rejilla de densidad que usa el render.
// La niebla no se dibuja: al alejar la cámara taparía lo que están haciendo las IAs.

import * as THREE from "three"

const box = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5)
const vertexShader = "out vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }"
const fragmentShader = `
  precision highp sampler3D;
  in vec3 vP; out vec4 outColor;
  uniform sampler3D uGrid; uniform mat4 uBack; uniform vec3 uSize, uColor, uHot, uEdge, uSun; uniform float uSigma, uGlow, uFire; uniform sampler2D uRamp;
  float at(vec3 p) { float q = any(lessThan(p, vec3(0.))) || any(greaterThan(p, vec3(1.))) ? 0. : texture(uGrid, p).r; return q * q; }
  void main() {
    vec3 eye = (uBack * vec4(cameraPosition, 1.)).xyz, d = normalize(vP - eye), q = 1. / (d + vec3(1e-9)), a = -eye * q, b = (1. - eye) * q, lo = min(a, b), hi = max(a, b);
    float t0 = max(0., max(lo.x, max(lo.y, lo.z))), t1 = min(hi.x, min(hi.y, hi.z));
    if (t1 <= t0) discard;
    const int N = 56;
    float dt = (t1 - t0) / float(N), k = uSigma * length(d * uSize) * dt, T = 1.;
    // Cada píxel empieza en un punto distinto: sin eso se verían capas
    float t = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
    vec3 sum = vec3(0.);
    float shade = uSigma * length(uSun * uSize) * .5;
    for (int i = 0; i < N && T > .01; i++, t += dt) {
      vec3 p = eye + d * t;
      float n = at(p);
      // Lo simulado brilla por su calor (el canal verde), con los colores de su tabla
      if (uFire > 0. && !any(lessThan(p, vec3(0.))) && !any(greaterThan(p, vec3(1.)))) sum += T * uFire * length(d * uSize) * dt * texture(uRamp, vec2((texture(uGrid, p).g * 63. + .5) / 64., .5)).rgb;
      if (n <= 0.) continue;
      float e = 1. - exp(-k * n), sun = exp(-shade * (at(p + uSun * .25) + at(p + uSun * .75)));
      sum += T * e * (uColor * (.38 + 1.25 * sun) + mix(uEdge, uHot, n) * uGlow);
      T *= 1. - e;
    }
    if (T > .997 && max(sum.r, max(sum.g, sum.b)) < .003) discard;
    #ifdef TONE_MAPPING
      sum = toneMapping(sum);
    #endif
    outColor = vec4(linearToOutputTexel(vec4(sum, 1.)).rgb, 1. - T);
  }`

/** Lo que se dibuja de un volumen, a partir de lo que manda el motor (/api/air). */
export function airMesh({ header: h, buf, offset }) {
  // De una simulación vienen muchos fotogramas seguidos, con humo y calor en cada celda
  const [x, y, z] = h.cells, film = h.film, one = x * y * z * (film ? 2 : 1), frame = (i) => new Uint8Array(buf, offset + one * i, one), grid = new THREE.Data3DTexture(frame(film ? film.best : 0), x, y, z)
  grid.format = film ? THREE.RGFormat : THREE.RedFormat
  grid.minFilter = grid.magFilter = THREE.LinearFilter
  grid.unpackAlignment = 1
  grid.needsUpdate = true
  const ramp = new THREE.DataTexture(new Float32Array(h.ramp ? h.ramp.flatMap((c) => [...c, 1]) : [0, 0, 0, 1]), h.ramp?.length ?? 1, 1, THREE.RGBAFormat, THREE.FloatType)
  ramp.needsUpdate = true
  const mesh = new THREE.Mesh(box, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader, fragmentShader, transparent: true, depthWrite: false, premultipliedAlpha: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: {
      uGrid: { value: grid }, uBack: { value: new THREE.Matrix4() }, uSize: { value: new THREE.Vector3(...h.size) }, uSigma: { value: h.sigma }, uColor: { value: new THREE.Color(h.color) }, uSun: { value: new THREE.Vector3() },
      uHot: { value: new THREE.Color(h.glow?.color ?? 0) }, uEdge: { value: new THREE.Color(h.glow?.edge ?? 0) }, uGlow: { value: film ? 0 : Math.min(6, (h.glow?.strength ?? 0) * 0.35) }, uFire: { value: h.ramp ? 0.35 : 0 }, uRamp: { value: ramp },
    },
  }))
  mesh.matrixAutoUpdate = false
  mesh.renderOrder = 5
  const fit = new THREE.Matrix4().makeScale(...h.size).multiply(new THREE.Matrix4().makeTranslation(-0.5, -0.5, 0)), eye = new THREE.Vector3(), u = mesh.material.uniforms
  /** La pone en su sitio. */
  mesh.userData.place = (matrix) => {
    mesh.matrix.fromArray(matrix).multiply(fit)
    mesh.matrixWorldNeedsUpdate = true
    u.uBack.value.copy(mesh.matrix).invert()
    // Hacia la luz principal del visor, dentro de la caja: un cuarto de su lado menor
    u.uSun.value.set(0.45, -0.6, 0.75).normalize().transformDirection(u.uBack.value).divide(u.uSize.value).multiplyScalar(0.3 * Math.min(...h.size))
  }
  /** El fotograma `i` de una simulación; −1, nada: aún no ha empezado o ya se ha acabado. */
  let shown = film?.best
  mesh.userData.pour = (i) => {
    if (!film) return
    if (i < 0) return void (mesh.visible = false)
    const at = Math.min(film.frames - 1, Math.floor(i / film.skip))
    if (at === shown) return
    shown = at
    grid.image.data = frame(at)
    grid.needsUpdate = true
  }
  mesh.userData.still = () => mesh.userData.pour(film ? film.best * film.skip : 0)
  // Con la cámara dentro no se ven las caras de fuera: se dibujan las de dentro, por encima de todo
  mesh.onBeforeRender = (_r, _s, camera) => {
    eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(u.uBack.value)
    const inside = eye.x > -0.02 && eye.x < 1.02 && eye.y > -0.02 && eye.y < 1.02 && eye.z > -0.02 && eye.z < 1.02, side = inside ? THREE.BackSide : THREE.FrontSide
    if (mesh.material.side !== side) mesh.material.side = side
    mesh.material.depthTest = !inside
  }
  mesh.userData.free = () => {
    grid.dispose()
    ramp.dispose()
    mesh.material.dispose()
  }
  return mesh
}
