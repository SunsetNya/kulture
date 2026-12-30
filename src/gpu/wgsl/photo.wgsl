// Las fotos de un material. Gemelo de src/tex/photo.ts (ahí se explica cómo van guardadas y cómo se proyectan): si
// cambia uno, cambia el otro. test/gpu.test.ts los compara punto a punto.
//
// Foto (PHOTO_STRIDE palabras de `data`): 0 dónde empieza en `texels` · 1 ancho · 2 alto · 3 niveles · 4 palabras por punto
// · 5 qué trae (HAS) · 6 proyección · 7 cómo se repite · 8 fotos por metro (2) · 10 coseno y seno del giro · 12 lo que se
// corre (2) · 14 ¿agujerea? · 15 ganancia del color (3) · 18 rugosidad que se suma · 19 pendiente a lo ancho y a lo alto (2)
// · 21 luz que da · 22 tabla de UV (0 = no hay) · 23 sitio donde va pegada (14); si sigue UV, k y t: sus planos van a tamaño
// unidad y el punto se lleva allí con (p − t) · k · 37 dónde empieza cada nivel, en puntos (13)

@group(0) @binding(7) var<storage, read> texels: array<u32>;

const PH_CUT = 14u;
const PH_GAIN = 15u;
const PH_ROUGH = 18u;
const PH_GLOW = 21u;
const PH_PLACE = 23u;
const PH_LEVELS = 37u;
const HAS_COLOR = 1u;
const HAS_ROUGH = 2u;
const HAS_METAL = 4u;
const HAS_SLOPE = 16u;
const HAS_ALPHA = 32u;
const HAS_DATA = 64u;
const HAS_RELATIVE = 128u;
const WANT_COLOR = 1u;
const WANT_DATA = 2u;
const WANT_SLOPE = 4u;

struct Photo {
  color: vec3f, alpha: f32,
  data: vec3f, // rugosidad, metal y altura
  grad: vec3f, // hacia dónde y cuánto sube el relieve
}
/// Lo que dejó la última foto mirada
var<private> PHO: Photo;
/// Una toma: lo mismo, con la pendiente a lo ancho y a lo alto de la foto
var<private> shColor: vec4f;
var<private> shData: vec3f;
var<private> shSlope: vec2f;

fn F2(i: u32) -> vec2f { return vec2f(F(i), F(i + 1u)); }

/// Suma la foto en `uv` (hacia la derecha y hacia arriba, en fotos), eligiendo el nivel por los puntos que caben en un píxel
fn photoTap(ph: u32, uv0: vec2f, lam: f32, weight: f32, want: u32, wrap: bool) {
  let uv = select(uv0, uv0 - floor(uv0), wrap);
  let st = data[ph + 4u];
  let has = data[ph + 5u];
  let l = clamp(lam, 0.0, f32(data[ph + 3u] - 1u));
  let k = floor(l);
  for (var i = 0u; i < 2u; i++) {
    let wl = weight * select(l - k, 1.0 - (l - k), i == 0u);
    if (wl <= 0.0) { continue; }
    let level = u32(k) + i;
    let size = vec2i(max(vec2u(data[ph + 1u], data[ph + 2u]) >> vec2u(level), vec2u(1u)));
    let at = vec2f(uv.x, 1.0 - uv.y) * vec2f(size) - 0.5;
    let f = at - floor(at);
    var a = vec2i(floor(at));
    var b = a + 1;
    if (wrap) {
      a = select(a, a + size, a < vec2i(0));
      b = select(b, b - size, b >= size);
    } else {
      a = max(a, vec2i(0));
      b = min(b, size - 1);
    }
    let base = data[ph + PH_LEVELS + level];
    for (var c = 0u; c < 4u; c++) {
      let right = (c & 1u) != 0u;
      let low = (c & 2u) != 0u;
      let w = wl * select(1.0 - f.x, f.x, right) * select(1.0 - f.y, f.y, low);
      var o = data[ph] + (base + u32(select(a.y, b.y, low) * size.x + select(a.x, b.x, right))) * st;
      if ((want & WANT_COLOR) != 0u) {
        let e = unpack4x8unorm(texels[o]);
        shColor += w * vec4f(e.rgb * e.rgb, e.a);
      }
      if ((has & HAS_DATA) != 0u) {
        o++;
        if ((want & WANT_DATA) != 0u) {
          let e = texels[o];
          shData += w * vec3f(f32(e & 255u) / 255.0, f32((e >> 8u) & 255u) / 255.0, f32(e >> 16u) / 65535.0);
        }
      }
      if ((want & WANT_SLOPE) != 0u && (has & HAS_SLOPE) != 0u) {
        let e = bitcast<i32>(texels[o + 1u]);
        shSlope += w * vec2f(f32((e << 16u) >> 16u), f32(e >> 16u)) / 32767.0;
      }
    }
  }
}

/// La foto en `uv`, según cómo se repite. Deja el resultado en shColor, shData y shSlope.
fn photoLook(ph: u32, uv: vec2f, lam: f32, want: u32) {
  shColor = vec4f(0.0);
  shData = vec3f(0.0);
  shSlope = vec2f(0.0);
  let rep = data[ph + 7u];
  var at = uv;
  var flip = vec2<bool>(false, false);
  var w = vec3f(1.0, 0.0, 0.0);
  var cell = vec2i(0);
  var r = 0;
  if (rep == 3u) { at = clamp(uv, vec2f(0.0), vec2f(1.0)); }
  if (rep == 1u) {
    // En espejo: una foto que no casa se repite sin juntas
    let m = uv - 2.0 * floor(uv * 0.5);
    flip = m > vec2f(1.0);
    at = select(m, 2.0 - m, flip);
  } else if (rep == 2u) {
    // Al azar: una rejilla de triángulos y, en cada esquina, un trozo distinto de la foto
    let s = vec2f(2.0 * uv.x - 0.57735027 * (2.0 * uv.y), 1.15470054 * (2.0 * uv.y));
    cell = vec2i(floor(s));
    let f = s - floor(s);
    let up = 1.0 - f.x - f.y > 0.0;
    r = select(1, 0, up);
    w = select(vec3f(f.x + f.y - 1.0, 1.0 - f.y, 1.0 - f.x), vec3f(1.0 - f.x - f.y, f.y, f.x), up);
    w = w * w * w;
    w = w * w;
    w /= w.x + w.y + w.z;
  }
  for (var k = 0; k < 3; k++) {
    if (w[k] < 0.004) { continue; }
    var q = at;
    if (rep == 2u) {
      let h = hash3(bitcast<u32>(cell.x + select(r, 1 - r, k == 2)), bitcast<u32>(cell.y + select(r, 1 - r, k == 1)), 0x3a7u);
      q += vec2f(f32(h & 65535u), f32(h >> 16u)) / 65536.0;
    }
    photoTap(ph, q, lam, w[k], want, rep == 0u || rep == 2u);
  }
  shSlope = select(shSlope, -shSlope, flip);
}

/// Cuántos puntos de la foto caben en un píxel (en potencias de dos). `per` = fotos por metro
fn photoLevel(ph: u32, per: vec2f) -> f32 {
  if (FOOT <= 0.0) { return 0.0; }
  return log2(FOOT * max(f32(data[ph + 1u]) * per.x, f32(data[ph + 2u]) * per.y) + 1e-30) - 0.5;
}

/// La foto en un punto: escribe PHO y devuelve cuánto cubre. El punto y la normal, en el marco del dibujo; para las
/// pegadas en un sitio y las que siguen UV, en el del objeto.
fn samplePhoto(ph: u32, p: vec3f, n: vec3f, tri: u32, want: u32) -> f32 {
  PHO = Photo();
  let proj = data[ph + 6u];
  let per = F2(ph + 8u);
  let slope = F2(ph + 19u);
  // Los tres pasos del recorrido son las tres caras; las otras proyecciones solo dan uno
  var weight = vec3f(1.0, 0.0, 0.0);
  var cover = 1.0;
  var uv = vec2f(0.0);
  var du = vec3f(0.0); // hacia dónde crece la foto a lo ancho y a lo alto, sobre el objeto
  var dv = vec3f(0.0);
  var lam = 0.0;
  if (proj <= 3u) {
    weight = n * n;
    weight = weight * weight;
    weight = weight * weight;
    if (proj != 0u) { weight = vec3f(vec3u(proj) == vec3u(1u, 2u, 3u)); }
    let cut = 0.02 * (weight.x + weight.y + weight.z);
    weight = select(weight, vec3f(0.0), weight < vec3f(cut));
    let sum = weight.x + weight.y + weight.z;
    weight /= select(sum, 1.0, sum == 0.0);
    lam = photoLevel(ph, per);
  } else if (proj == 4u) {
    let table = data[ph + 22u];
    if (table == 0u) { return 0.0; }
    let o = table + tri * 8u;
    let k = F(ph + PH_PLACE);
    let q = p - F3(ph + PH_PLACE + 1u);
    du = F3(o) * k;
    dv = F3(o + 4u) * k;
    uv = vec2f(dot(du, q) + F(o + 3u), dot(dv, q) + F(o + 7u));
    lam = photoLevel(ph, per * vec2f(length(du), length(dv)));
    // Un mapa de normales da la misma pendiente a cualquier tamaño; una altura, más cuanto más pequeña se ve la foto
    if ((data[ph + 5u] & HAS_RELATIVE) == 0u) {
      du /= max(length(du), 1e-10);
      dv /= max(length(dv), 1e-10);
    }
  } else {
    let P = ph + PH_PLACE;
    let d = p - F3(P);
    du = F3(P + 3u);
    dv = F3(P + 6u);
    var away = F3(P + 9u);
    var across = dot(d, du);
    let height = dot(d, dv);
    let out = dot(d, away);
    if (proj == 6u) {
      let radius = F(P + 13u);
      let far = max(sqrt(across * across + out * out), 1e-12);
      if (abs(far - radius) > F(P + 12u)) { return 0.0; }
      let s = across / far;
      let c = out / far;
      across = atan2(s, c) * radius;
      let right = du;
      du = c * right - s * away;
      away = s * right + c * away;
    } else if (abs(out) > F(P + 12u)) { return 0.0; }
    uv = vec2f(across, height) * per + 0.5;
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 0.0; }
    let face = (dot(n, away) - 0.1) / 0.25;
    if (face <= 0.0) { return 0.0; }
    cover = select(face * face * (3.0 - 2.0 * face), 1.0, face >= 1.0);
    lam = photoLevel(ph, per);
  }
  let turn = F2(ph + 10u);
  for (var k = 0u; k < 3u; k++) {
    let w = weight[k];
    if (!(w > 0.0)) { continue; }
    if (proj <= 3u) {
      // Visto de frente, la derecha de la foto queda a la derecha
      let g = select(select(1.0, -1.0, select(n.x, n.z, k == 2u) < 0.0), select(-1.0, 1.0, n.y < 0.0), k == 1u);
      uv = vec2f(g * select(p.x, p.y, k == 0u), select(p.z, p.y, k == 2u));
      du = select(vec3f(g, 0.0, 0.0), vec3f(0.0, g, 0.0), k == 0u);
      dv = select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), k == 2u);
    }
    if (proj <= 4u) { uv = vec2f(turn.x * uv.x + turn.y * uv.y, turn.x * uv.y - turn.y * uv.x) * per + F2(ph + 12u); }
    photoLook(ph, uv, lam, want);
    PHO.color += w * shColor.rgb;
    PHO.alpha += w * shColor.a;
    PHO.data += w * shData;
    if ((want & WANT_SLOPE) != 0u) {
      var s = shSlope * slope;
      if (proj <= 4u) { s = vec2f(s.x * turn.x - s.y * turn.y, s.x * turn.y + s.y * turn.x); }
      PHO.grad += w * (s.x * du + s.y * dv);
    }
  }
  return cover;
}

/// Valor de un canal de la última foto mirada (CHANNELS en photo.ts)
fn photoChannel(ch: u32) -> f32 {
  switch (ch) {
    case 0u: { return sqrt(dot(PHO.color, vec3f(0.2126, 0.7152, 0.0722))); }
    case 1u: { return PHO.alpha; }
    case 2u: { return PHO.data.z; }
    case 3u: { return PHO.data.x; }
    case 4u: { return PHO.data.y; }
    default: { return sqrt(PHO.color[ch - 5u]); }
  }
}
