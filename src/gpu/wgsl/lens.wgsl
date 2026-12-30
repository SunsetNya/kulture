// Por dónde sale el rayo de un punto de la imagen, y en qué punto de ella cae uno del mundo, con cualquier cámara: la de siempre, sin perspectiva, un ojo
// de pez o la esfera desenrollada; con un ojo o con dos, uno al lado del otro o uno encima del otro. Gemela de src/render/lens.ts.

const L_NORMAL = 0u;
const L_FLAT = 1u;
const L_FISH = 2u;
const L_SPHERE = 3u;
struct Glass {
  eye: vec3f, tanX: f32, right: vec3f, tanY: f32, up: vec3f, kind: u32, fwd: vec3f,
  // Cuánto se corre el centro, en medias anchuras de lo que se traza; y lo que la lente dobla las rectas
  shift: vec2f, bend: vec2f,
  // Hasta qué ángulo llega el círculo de un ojo de pez (0: llena la imagen); metros de cada ojo al medio (0: uno solo); uno partido por la distancia a la
  // que las dos imágenes coinciden (0: miran en paralelo); y cómo van: 1, una al lado de la otra; 2, una encima de la otra
  gaze: vec4f,
  // Qué parte de la imagen entera es lo que se traza, y lo que se corre la lente en ella, en medias anchuras
  piece: vec4f,
}
/// `lit` false: fuera del círculo del ojo de pez, donde no llega luz
struct Line { o: vec3f, d: vec3f, lit: bool }

/// Lente que dobla las rectas (core/eye.ts, `bent` y `unbent`): a dónde va lo que debería caer en `q`, y de dónde viene lo que ha caído en `r`; los dos, en focales
fn bentBy(b: vec2f, q: vec2f) -> vec2f { let s = dot(q, q); return q * (1.0 + s * (b.x + s * b.y)); }
fn unbentBy(b: vec2f, p: vec2f) -> vec2f {
  let r = length(p);
  if ((b.x == 0.0 && b.y == 0.0) || r < 1e-6) { return p; }
  var q = r;
  for (var i = 0; i < 6; i++) { let s = q * q; q -= (q * (1.0 + s * (b.x + s * b.y)) - r) / max(0.05, 1.0 + s * (3.0 * b.x + 5.0 * s * b.y)); }
  return p * (q / r);
}

/// De un sitio de lo que se traza (0 a 1) a uno de la imagen entera, y al revés
fn wholeOf(c: Glass, g: vec2f) -> vec2f {
  let u = (vec2f(g.x * 2.0 - 1.0, 1.0 - g.y * 2.0) + c.shift) * c.piece.xy - c.piece.zw;
  return vec2f(0.5 + 0.5 * u.x, 0.5 - 0.5 * u.y);
}
/// Con dos ojos, de cuál es ese sitio: −1, el izquierdo; 1, el derecho. 0, si solo hay uno. Lo que se sale un poco por el borde sigue siendo del píxel del que ha salido
fn sideOf(c: Glass, g: vec2f) -> f32 {
  if (c.gaze.y == 0.0) { return 0.0; }
  let w = wholeOf(c, g);
  return select(-1.0, 1.0, select(w.x, w.y, c.gaze.w > 1.5) >= 0.5);
}
/// Cerca de los polos los dos ojos se juntan: allí no hay un lado hacia el que separarlos
fn apartAt(c: Glass, side: f32, up: f32) -> f32 { return side * c.gaze.y * (1.0 - smoothstep(1.05, 1.4, abs(up))); }

fn lineOf(c: Glass, g: vec2f, side: f32) -> Line {
  var p = (vec2f(g.x * 2.0 - 1.0, 1.0 - g.y * 2.0) + c.shift) * vec2f(c.tanX, c.tanY);
  if (side != 0.0) {
    var w = wholeOf(c, g);
    let half = 0.5 * (side + 1.0);
    if (c.gaze.w > 1.5) { w.y = w.y * 2.0 - half; } else { w.x = w.x * 2.0 - half; }
    p = (vec2f(w.x * 2.0 - 1.0, 1.0 - w.y * 2.0) + c.piece.zw) * vec2f(c.tanX, c.tanY) / c.piece.xy;
  }
  let apart = side * c.gaze.y;
  if (c.kind == L_SPHERE) {
    let a = p.x * 3.14159265358979;
    let b = p.y * 1.5707963267949;
    let d = normalize(c.fwd * (cos(b) * cos(a)) + c.right * (cos(b) * sin(a)) + c.up * sin(b));
    if (side == 0.0) { return Line(c.eye, d, true); }
    // En media esfera los dos ojos miran al frente; en la entera, giran con la cabeza
    if (c.tanX / c.piece.x < 0.75) { return Line(c.eye + c.right * apart, d, true); }
    return Line(c.eye + (c.right * cos(a) - c.fwd * sin(a)) * apartAt(c, side, b), d, true);
  }
  if (c.kind == L_FISH) {
    let a = length(p);
    let k = select(sin(a) / a, 1.0, a < 1e-5);
    return Line(c.eye + c.right * apart, normalize(c.fwd * cos(a) + (c.right * p.x + c.up * p.y) * k), c.gaze.x == 0.0 || a <= c.gaze.x);
  }
  var r = unbentBy(c.bend, p);
  r.x -= apart * c.gaze.z;
  let out = c.right * r.x + c.up * r.y;
  if (c.kind == L_FLAT) { return Line(c.eye + out, c.fwd, true); }
  return Line(c.eye + c.right * apart, normalize(c.fwd + out), true);
}

/// Dónde cae en lo que se traza (0 a 1) un punto del mundo, visto por ese ojo; z: a qué distancia está, negativa si queda detrás
fn spotOf(c: Glass, at: vec3f, side: f32) -> vec3f {
  var d = at - c.eye;
  var p = vec2f(0.0);
  var far = 0.0;
  if (c.kind == L_SPHERE) {
    if (side != 0.0 && c.tanX / c.piece.x < 0.75) { d -= c.right * side * c.gaze.y; }
    let x = dot(d, c.fwd);
    let y = dot(d, c.right);
    let z = dot(d, c.up);
    var flat = length(vec2f(x, y));
    var a = atan2(y, x);
    if (side != 0.0 && c.tanX / c.piece.x >= 0.75) {
      let h = apartAt(c, side, atan2(z, flat));
      a -= asin(clamp(h / max(flat, 1e-6), -1.0, 1.0));
      flat = sqrt(max(flat * flat - h * h, 0.0));
      if (a > 3.14159265358979) { a -= 6.28318530717959; }
      if (a < -3.14159265358979) { a += 6.28318530717959; }
    }
    far = length(vec2f(flat, z));
    p = vec2f(a / 3.14159265358979, atan2(z, flat) / 1.5707963267949);
  } else {
    let apart = side * c.gaze.y;
    d -= c.right * apart;
    let z = dot(d, c.fwd);
    let q = vec2f(dot(d, c.right), dot(d, c.up));
    far = length(d);
    if (c.kind == L_FISH) {
      let r = length(q);
      p = select(q * (atan2(r, z) / r), vec2f(0.0), r < 1e-9);
    } else if (c.kind == L_FLAT) {
      far = z;
      p = q;
    } else {
      if (!(z > 1e-6)) { return vec3f(-9.0, -9.0, -1.0); }
      p = bentBy(c.bend, q / z + vec2f(apart * c.gaze.z, 0.0));
    }
  }
  var u = p / vec2f(c.tanX, c.tanY) - c.shift;
  if (side != 0.0) {
    let e = p / vec2f(c.tanX, c.tanY) * c.piece.xy - c.piece.zw;
    var w = vec2f(0.5 + 0.5 * e.x, 0.5 - 0.5 * e.y);
    let half = 0.5 * (side + 1.0);
    if (c.gaze.w > 1.5) { w.y = 0.5 * (w.y + half); } else { w.x = 0.5 * (w.x + half); }
    u = (vec2f(w.x * 2.0 - 1.0, 1.0 - w.y * 2.0) + c.piece.zw) / c.piece.xy - c.shift;
  }
  return vec3f((u.x + 1.0) * 0.5, (1.0 - u.y) * 0.5, far);
}
