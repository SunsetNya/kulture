// Luces y entorno en la GPU: las mismas fórmulas que src/render/lights.ts y env.ts. Cada luz ocupa 28 números, con la
// disposición de packLights.

const LIGHT_STRIDE = 28u;
const L_SPOT = 1u;
const L_SUN = 2u;
const L_AREA = 3u;

/// pdf 0 = luz sin tamaño: `rad` es la irradiancia perpendicular ya lista
struct LightSample { dir: vec3f, dist: f32, rad: vec3f, pdf: f32, ok: bool }

fn spotMask(lo: f32, hi: f32, c: f32) -> f32 {
  let t = clamp((c - lo) / (hi - lo), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
/// Dirección a un ángulo dado de un eje. `omc` = 1 − cos, para no perder los conos muy estrechos (el sol) en float32
fn coneDir(axis: vec3f, omc: f32, phi: f32) -> vec3f {
  let cosT = 1.0 - omc;
  let sinT = sqrt(max(0.0, omc * (2.0 - omc)));
  let t = tangentOf(axis);
  return normalize(t * (cos(phi) * sinT) + cross(axis, t) * (sin(phi) * sinT) + axis * cosT);
}

/// Lo que queda de una luz con tope (`reach`, que aquí llega en [22]) a esta distancia de su centro, al cuadrado
fn leftOf(o: u32, far2: f32) -> f32 {
  let reach = select(LF(o + 22u), 0.0, lightType(o) == L_SUN);
  if (!(reach > 0.0)) { return 1.0; }
  let q = far2 / (reach * reach);
  let k = max(0.0, 1.0 - q * q);
  return k * k;
}
/// Lo que llega a un punto por ese tope y por el dibujo que lleva delante la luz (dress en src/render/lights.ts)
fn dressOf(i: u32, p: vec3f) -> vec3f {
  let o = S.lights + i * LIGHT_STRIDE;
  let v = p - LF3(o + 1u);
  let some = leftOf(o, dot(v, v));
  if (some <= 0.0 || data[o + 24u] == 0u) { return vec3f(some); }
  return some * paintOf(i, p);
}
fn paintOf(i: u32, p: vec3f) -> vec3f {
  let o = S.lights + i * LIGHT_STRIDE;
  let kind = data[o + 24u];
  let at = data[o + 25u];
  let w = i32(data[o + 26u]);
  let h = i32(data[o + 27u]);
  let d = p - LF3(o + 1u);
  let a = dot(d, LD3(o + 7u));
  let b = dot(d, LD3(o + 10u));
  let c = dot(d, LD3(o + 4u));
  var u = 0.0;
  var v = 0.0;
  if (kind == 1u) {
    u = atan2(b, a) / (2.0 * PI) * f32(w);
    v = acos(clamp(c / max(length(d), 1e-12), -1.0, 1.0)) / PI * f32(h - 1);
  } else if (kind == 3u) {
    u = fract(a / (2.0 * LF(o + 20u)) + 0.5) * f32(w) - 0.5;
    v = fract(0.5 - b / (2.0 * LF(o + 21u))) * f32(h) - 0.5;
  } else {
    let cosH = LF(o + 18u);
    let wide = sqrt(max(0.0, 1.0 - cosH * cosH)) / max(1e-3, cosH) * LF(o + 20u);
    if (!(c > 0.0)) { return vec3f(0.0); }
    let q = vec2f(a, b) / (c * wide);
    if (max(abs(q.x), abs(q.y)) > 1.0) { return vec3f(0.0); }
    u = (q.x * 0.5 + 0.5) * f32(w) - 0.5;
    v = (0.5 - q.y * 0.5) * f32(h) - 0.5;
  }
  let i0 = i32(floor(u));
  let j0 = i32(floor(v));
  var c0 = (i0 % w + w) % w;
  var c1 = (i0 + 1 + w) % w;
  if (kind == 2u) {
    c0 = clamp(i0, 0, w - 1);
    c1 = clamp(i0 + 1, 0, w - 1);
  }
  var r0 = clamp(j0, 0, h - 1);
  var r1 = clamp(j0 + 1, 0, h - 1);
  if (kind == 3u) {
    r0 = (j0 % h + h) % h;
    r1 = (j0 + 1 + h) % h;
  }
  let q0 = at + u32(r0 * w);
  let q1 = at + u32(r1 * w);
  let s = u - f32(i0);
  return mix(mix(envTexel(q0 + u32(c0)), envTexel(q0 + u32(c1)), s), mix(envTexel(q1 + u32(c0)), envTexel(q1 + u32(c1)), s), v - f32(j0));
}
fn sampleLight(i: u32, p: vec3f, u: vec2f) -> LightSample {
  var r = bareLight(i, p, u);
  if (r.ok) {
    r.rad *= dressOf(i, p);
    r.ok = maxc(r.rad) > 0.0;
  }
  return r;
}
fn bareLight(i: u32, p: vec3f, u: vec2f) -> LightSample {
  let o = S.lights + i * LIGHT_STRIDE;
  let ty = lightType(o);
  let power = LF(o + 16u);
  let color = LF3(o + 13u);
  let facing = LD3(o + 4u);
  var r: LightSample;
  if (ty == L_SUN) {
    // Aquí [22] llega como 1 − cos del semiángulo
    let omc = LF(o + 22u);
    r.dist = FAR;
    r.ok = true;
    if (omc <= 0.0) {
      r.dir = -facing;
      r.rad = color * power;
      return r;
    }
    r.dir = coneDir(-facing, u.x * omc, 2.0 * PI * u.y);
    r.rad = color * power / (PI * omc * (2.0 - omc));
    r.pdf = 1.0 / (2.0 * PI * omc);
    return r;
  }
  if (ty == L_AREA) {
    let hu = LF(o + 20u);
    let hv = LF(o + 21u);
    let d = LF3(o + 1u) + LD3(o + 7u) * ((2.0 * u.x - 1.0) * hu) + LD3(o + 10u) * ((2.0 * u.y - 1.0) * hv) - p;
    let d2 = dot(d, d);
    let dist = sqrt(d2);
    if (!(dist > 1e-7)) { return r; }
    let cosL = -dot(d, facing) / dist;
    if (!(cosL > 1e-6)) { return r; }
    let area = 4.0 * hu * hv;
    r.dir = d / dist;
    r.dist = dist;
    r.rad = color * power / (PI * area);
    r.pdf = d2 / (area * cosL);
    r.ok = true;
    return r;
  }
  let d = LF3(o + 1u) - p;
  let d2 = dot(d, d);
  let dist = sqrt(d2);
  if (!(dist > 1e-7)) { return r; }
  let a = d / dist;
  var I = power / (4.0 * PI);
  if (ty == L_SPOT) { I *= spotMask(LF(o + 18u), LF(o + 19u), -dot(a, facing)); }
  if (!(I > 0.0)) { return r; }
  r.ok = true;
  let rad = LF(o + 17u);
  if (!(rad > 0.0) || dist <= rad * 1.0001) {
    r.dir = a;
    r.dist = dist;
    if (rad < 0.0) {
      // Negativo: sin forma que se vea, pero su luz sale de toda una bola de ese radio. Cada vez, de un punto de ella: así su sombra es suave
      let z = 1.0 - 2.0 * u.x;
      let e = d - rad * vec3f(sqrt(max(0.0, 1.0 - z * z)) * vec2f(cos(2.0 * PI * u.y), sin(2.0 * PI * u.y)), z);
      let e2 = dot(e, e);
      r.dist = sqrt(e2);
      r.dir = e / max(r.dist, 1e-7);
      r.rad = color * I / (e2 + 0.1 * rad * rad);
      return r;
    }
    r.rad = color * I / d2;
    return r;
  }
  let q = rad * rad / d2;
  let omc = q / (1.0 + sqrt(1.0 - q));
  let k = u.x * omc;
  r.dir = coneDir(a, k, 2.0 * PI * u.y);
  r.dist = dist * (1.0 - k) - sqrt(max(0.0, rad * rad - d2 * k * (2.0 - k)));
  r.rad = color * I / (PI * rad * rad);
  r.pdf = 1.0 / (2.0 * PI * omc);
  return r;
}

/// Aporte aproximado, sin sombras, de una luz en un punto: para elegir con probabilidad proporcional
fn lightWeight(i: u32, p: vec3f) -> f32 {
  let o = S.lights + i * LIGHT_STRIDE;
  let ty = lightType(o);
  let lp = (lum(LF3(o + 13u)) + 1e-4) * LF(o + 16u);
  if (ty == L_SUN) { return lp; }
  let d = LF3(o + 1u) - p;
  let d2 = dot(d, d) + 1e-12;
  let some = leftOf(o, d2);
  if (some <= 0.0) { return 0.0; }
  if (ty == L_AREA) {
    let cosL = -dot(d, LD3(o + 4u)) / sqrt(d2);
    if (!(cosL > 0.0)) { return 0.0; }
    return some * lp * (cosL + 0.1) / (PI * (d2 + 4.0 * LF(o + 20u) * LF(o + 21u)));
  }
  var mask = 1.0;
  if (ty == L_SPOT) { mask = spotMask(LF(o + 18u), LF(o + 19u), -dot(d, LD3(o + 4u)) / sqrt(d2)); }
  let near = min(0.0, LF(o + 17u));
  return some * lp * mask / (4.0 * PI * (d2 + near * near));
}

struct LightHit { t: f32, rad: vec3f, pdf: f32, id: u32 }
/// La luz con forma (esfera o rectángulo) más cercana que toca un rayo antes de tMax
fn hitLights(ro: vec3f, d: vec3f, tMax: f32) -> LightHit {
  var h: LightHit;
  h.id = NONE;
  h.t = tMax;
  for (var i = 0u; i < S.nLights; i++) {
    let o = S.lights + i * LIGHT_STRIDE;
    let ty = lightType(o);
    let rad = LF(o + 17u);
    if (ty == L_AREA) {
      let n = LD3(o + 4u);
      let denom = dot(d, n);
      if (!(denom < -1e-7)) { continue; }
      let c = LF3(o + 1u);
      let t = dot(c - ro, n) / denom;
      if (!(t > 1e-6 && t < h.t)) { continue; }
      let q = ro + d * t - c;
      let hu = LF(o + 20u);
      let hv = LF(o + 21u);
      if (abs(dot(q, LD3(o + 7u))) > hu || abs(dot(q, LD3(o + 10u))) > hv) { continue; }
      let area = 4.0 * hu * hv;
      h.id = i;
      h.t = t;
      h.rad = LF3(o + 13u) * LF(o + 16u) / (PI * area);
      h.pdf = t * t / (area * -denom);
    } else if (ty != L_SUN && rad > 0.0) {
      let c = LF3(o + 1u) - ro;
      let d2 = dot(c, c);
      let b = dot(c, d);
      if (d2 <= rad * rad * 1.0002 || !(b > 0.0)) { continue; }
      // Distancia del centro a la recta por el residuo: b² − d² + r² pierde las bombillas pequeñas en float32
      let e = c - d * b;
      let disc = rad * rad - dot(e, e);
      if (!(disc > 0.0)) { continue; }
      let t = b - sqrt(disc);
      if (!(t > 1e-6 && t < h.t)) { continue; }
      var I = LF(o + 16u) / (4.0 * PI);
      if (ty == L_SPOT) { I *= spotMask(LF(o + 18u), LF(o + 19u), -dot(c, LD3(o + 4u)) / sqrt(d2)); }
      if (!(I > 0.0)) { continue; }
      let q = rad * rad / d2;
      h.id = i;
      h.t = t;
      h.rad = LF3(o + 13u) * I / (PI * rad * rad);
      h.pdf = 1.0 / (2.0 * PI * (q / (1.0 + sqrt(1.0 - q))));
    }
  }
  if (h.id != NONE) { h.rad *= dressOf(h.id, ro); }
  return h;
}
/// Radiancia (xyz) y pdf ponderado (w) de los soles con tamaño que cubren una dirección. `p` = punto anterior, y `gain`, cómo se
/// eligieron ahí las luces (chanceOf en emitters.wgsl)
fn sunsRadiance(d: vec3f, p: vec3f, gain: f32) -> vec4f {
  var r = vec4f(0.0);
  for (var i = 0u; i < S.nLights; i++) {
    let o = S.lights + i * LIGHT_STRIDE;
    let omc = LF(o + 22u);
    if (lightType(o) != L_SUN || omc <= 0.0) { continue; }
    // 1 − cos del ángulo con el centro del disco, por la distancia entre vectores unitarios
    let e = d + LD3(o + 4u);
    if (dot(e, e) * 0.5 > omc) { continue; }
    let pick = min(1.0, lightWeight(i, p) * gain);
    r += vec4f(dressOf(i, p) * LF3(o + 13u) * LF(o + 16u) / (PI * omc * (2.0 - omc)), pick / (2.0 * PI * omc));
  }
  return r;
}

// ------------------------------------------------------------------ entorno

// Registro (S.env): 0 cos giro · 1 sen · 2 fuerza · 3 tipo · 4..12 colores · 13 marginal · 14 condicional · 15 ancho ·
// 16 alto · 17 cajas de luz (nº) · 18 cajas (posición) · 19 imagen esférica · 20 ancho · 21 alto · 22 reparto de filas ·
// 23 nubes altas (0 = no hay): ancho, alto, carta de lo que tapan (cuatro cuadros por palabra), cielo sin ellas y con ellas cerradas ·
// 24 el aire hasta lo lejos (0 = no hay), como lo deja aerial.ts
fn smooth01(lo: f32, hi: f32, v: f32) -> f32 {
  let t = clamp((v - lo) / (hi - lo), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn envPreset(d: vec3f) -> vec3f {
  let e = S.env;
  let ty = data[e + 3u];
  let z = d.z;
  if (ty == 0u) {
    var g = 0.07 + select(0.035, 0.09, z >= 0.0) * z;
    let n = data[e + 17u];
    var b = data[e + 18u];
    for (var i = 0u; i < n; i++) {
      // Caja de luz: centro (3), eje horizontal (3), eje vertical (3), semitamaños (2), radiancia
      let c = dot(d, F3(b));
      if (c > 0.05) {
        let q = abs(vec2f(dot(d, F3(b + 3u)), dot(d, F3(b + 6u)))) / c;
        let hu = F(b + 9u);
        let hv = F(b + 10u);
        g += F(b + 11u) * (1.0 - smooth01(hu * 0.8, hu * 1.2, q.x)) * (1.0 - smooth01(hv * 0.8, hv * 1.2, q.y));
      }
      b += 12u;
    }
    return vec3f(g, g, g * 1.02);
  }
  if (ty == 1u) { return vec3f(0.62 + select(0.32, 0.4, z >= 0.0) * z); }
  if (ty == 2u) {
    if (z >= 0.0) {
      let k = 1.0 - z;
      return mix(vec3f(0.32, 0.52, 1.0), vec3f(1.05, 1.1, 1.2), k * k * k);
    }
    return mix(vec3f(1.05, 1.1, 1.2), vec3f(0.2, 0.17, 0.14), smooth01(0.0, 0.15, -z));
  }
  return mix(F3(e + 7u), select(F3(e + 10u), F3(e + 4u), z >= 0.0), sqrt(abs(z)));
}
/// Un píxel de la imagen: 9 bits por color y 5 de exponente común (packRGB de src/render/hdr.ts)
fn envTexel(i: u32) -> vec3f {
  let v = data[i];
  return vec3f(vec3u(v & 511u, (v >> 9u) & 511u, (v >> 18u) & 511u)) * exp2(f32(v >> 27u) - 24.0);
}
/// Color de la imagen esférica en una dirección, interpolado entre los cuatro píxeles vecinos
fn envImage(at: u32, d: vec3f) -> vec3f {
  let e = S.env;
  let w = data[e + 20u];
  let h = data[e + 21u];
  let u = atan2(d.y, d.x) / (2.0 * PI) * f32(w) - 0.5;
  var v = 0.0;
  if (data[e + 22u] == 1u) {
    let s = sqrt(2.0 * asin(min(1.0, abs(d.z))) / PI);
    v = (0.5 - select(0.5, -0.5, d.z < 0.0) * s) * f32(h) - 0.5;
  } else { v = acos(clamp(d.z, -1.0, 1.0)) / PI * f32(h) - 0.5; }
  v = max(v, 0.0);
  let i = floor(u);
  let j = min(u32(v), h - 2u);
  let q = vec2f(u - i, min(v - f32(j), 1.0));
  let i0 = u32((i32(i) % i32(w) + i32(w)) % i32(w));
  let i1 = select(i0 + 1u, 0u, i0 + 1u == w);
  let a = at + j * w;
  let b = a + w;
  return mix(mix(envTexel(a + i0), envTexel(a + i1), q.x), mix(envTexel(b + i0), envTexel(b + i1), q.x), q.y);
}
fn envRadiance(d: vec3f) -> vec3f {
  let e = S.env;
  let c = F(e);
  let s = F(e + 1u);
  let p = vec3f(c * d.x + s * d.y, -s * d.x + c * d.y, d.z);
  if (data[e + 3u] == 4u) { return envImage(data[e + 19u], p) * F(e + 2u); }
  return envPreset(p) * F(e + 2u);
}
fn veilCell(at: u32, i: u32) -> f32 { return f32((data[at + (i >> 2u)] >> ((i & 3u) * 8u)) & 255u); }
/// Lo que tapan las nubes altas en una dirección de su cielo
fn veilAt(v: u32, d: vec3f) -> f32 {
  let w = data[v];
  let h = data[v + 1u];
  let at = data[v + 2u];
  let u = atan2(d.y, d.x) / (2.0 * PI) * f32(w) - 0.5;
  let t = clamp(asin(min(1.0, d.z)) / (0.5 * PI) * f32(h) - 0.5, 0.0, f32(h) - 1.001);
  let i = floor(u);
  let j = floor(t);
  let q = vec2f(u - i, t - j);
  let i0 = u32((i32(i) % i32(w) + i32(w)) % i32(w));
  let i1 = select(i0 + 1u, 0u, i0 + 1u == w);
  let a = u32(j) * w;
  let k = mix(mix(veilCell(at, a + i0), veilCell(at, a + i1), q.x), mix(veilCell(at, a + w + i0), veilCell(at, a + w + i1), q.x), q.y) / 255.0;
  return k * k;
}
/// Como envRadiance, para lo que se mira de frente o en un espejo: con las nubes altas en todo su detalle
fn envSeen(d: vec3f) -> vec3f {
  let e = S.env;
  let v = data[e + 23u];
  if (v == 0u || d.z <= 0.0) { return envRadiance(d); }
  let p = vec3f(F(e) * d.x + F(e + 1u) * d.y, -F(e + 1u) * d.x + F(e) * d.y, d.z);
  return mix(envImage(data[v + 3u], p), envImage(data[v + 4u], p), veilAt(v, p)) * F(e + 2u);
}
/// El aire hasta lo lejos (src/render/aerial.ts): cuánto deja pasar un tramo y la luz que pone por delante
struct Afar { through: vec3f, light: vec3f }
/// 1 − e^−x; con x pequeño se queda sin cifras y va por serie
fn fadedAir(x: f32) -> f32 { return select(1.0 - exp(-x), x * (1.0 - x * (0.5 - x / 6.0)), x < 0.02); }
fn airPile(a: u32, z: f32) -> f32 {
  let up = z - F(a + 3u);
  return select(F(a + 4u) * fadedAir(max(up, 0.0) / F(a + 4u)), up, up < 0.0);
}
fn airDense(a: u32, z: f32) -> f32 { return exp(-max(z - F(a + 3u), 0.0) / F(a + 4u)); }
/// El aire que está al sol, acumulado desde donde acaba la sombra
fn airSunny(a: u32, z: f32) -> f32 {
  let edge = F(a + 5u);
  let u = max(z - edge, 0.0);
  let h = 1.0 / (1.0 / F(a + 4u) + 1.0 / F(a + 12u));
  return airPile(a, max(z, edge)) - airPile(a, edge) - airDense(a, edge) * h * fadedAir(u / h);
}
fn airLit(a: u32, z: f32) -> f32 { return fadedAir(max(z - F(a + 5u), 0.0) / F(a + 12u)); }
/// Metros de aire de un tramo, y cuántos al sol
fn airThick(a: u32, z0: f32, z1: f32, t: f32) -> vec2f {
  let d = z1 - z0;
  if (abs(d) > 0.05) { return t * vec2f(airPile(a, z1) - airPile(a, z0), airSunny(a, z1) - airSunny(a, z0)) / d; }
  let r = t * airDense(a, z0);
  return vec2f(r, r * airLit(a, z0));
}
fn erf(x: f32) -> f32 {
  let a = abs(x);
  let p = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  let q = p * p;
  return sign(x) * (1.0 - 1.0 / (q * q));
}
fn aerialAlong(a: u32, ro: vec3f, d: vec3f, t: f32, open: bool) -> Afar {
  let up = max(d.z, 0.03);
  let sun = envRadiance(vec3f(d.xy * sqrt((1.0 - up * up) / max(1e-12, dot(d.xy, d.xy))), up)) * F3(a + 9u);
  let shade = F3(a + 6u);
  var r = Afar(vec3f(1.0), vec3f(0.0));
  if (!open) {
    var z0 = ro.z;
    for (var k = 0u; k < 2u; k++) {
      let long = select(0.65, 0.35, k == 0u) * t;
      let z1 = z0 + d.z * long;
      let m = airThick(a, z0, z1, long);
      let T = exp(-F3(a) * m.x);
      r.light += r.through * (1.0 - T) * mix(shade, sun, select(0.0, m.y / m.x, m.x > 1e-9));
      r.through *= T;
      z0 = z1;
    }
  }
  let n = u32(F(a + 13u));
  for (var i = 0u; i < n; i++) {
    let o = a + 14u + i * 7u;
    let p = (ro - F3(o)) * F3(o + 3u);
    let q = d * F3(o + 3u);
    let l = length(q);
    let b = dot(p, q) / l;
    let side = p - q * (b / l);
    let cover = fadedAir(F(o + 6u) * exp(-0.5 * dot(side, side)) * 0.5 * (erf((l * t + b) * 0.70710678) - erf(b * 0.70710678)));
    if (cover < 1e-4) { continue; }
    r.light = mix(r.light, mix(shade, sun, airLit(a, ro.z + d.z * max(0.0, -b) / l)), cover);
    r.through *= 1.0 - cover;
  }
  return r;
}
/// El cielo que se ve de frente desde un punto, con los jirones de niebla que haya por medio
fn skyFrom(ro: vec3f, d: vec3f) -> vec3f {
  let sky = envSeen(d);
  let a = data[S.env + 24u];
  if (a == 0u || F(a + 13u) < 0.5) { return sky; }
  let far = aerialAlong(a, ro, d, 1e6, true);
  return sky * far.through + far.light;
}
fn envPdf(d: vec3f) -> f32 {
  let e = S.env;
  let w = data[e + 15u];
  let h = data[e + 16u];
  let theta = acos(clamp(d.z, -1.0, 1.0));
  var phi = atan2(d.y, d.x);
  if (phi < 0.0) { phi += 2.0 * PI; }
  let j = min(u32(theta / PI * f32(h)), h - 1u);
  let i = min(u32(phi / (2.0 * PI) * f32(w)), w - 1u);
  let st = sqrt(max(0.0, 1.0 - d.z * d.z));
  if (!(st > 1e-7)) { return 0.0; }
  let m = data[e + 13u] + j;
  let c = data[e + 14u] + j * (w + 1u) + i;
  return (F(m + 1u) - F(m)) * (F(c + 1u) - F(c)) * f32(w * h) / (2.0 * PI * PI * st);
}
fn findCdf(base: u32, n: u32, u: f32) -> u32 {
  var lo = 0u;
  var hi = n;
  while (hi - lo > 1u) {
    let mid = (lo + hi) >> 1u;
    if (F(base + mid) <= u) { lo = mid; } else { hi = mid; }
  }
  return lo;
}
fn sampleEnv(u: vec2f) -> LightSample {
  let e = S.env;
  let w = data[e + 15u];
  let h = data[e + 16u];
  let mb = data[e + 13u];
  let j = findCdf(mb, h, u.x);
  let m0 = F(mb + j);
  let m1 = F(mb + j + 1u);
  let cb = data[e + 14u] + j * (w + 1u);
  let i = findCdf(cb, w, u.y);
  let c0 = F(cb + i);
  let c1 = F(cb + i + 1u);
  let fv = select(0.5, (u.x - m0) / (m1 - m0), m1 > m0);
  let fu = select(0.5, (u.y - c0) / (c1 - c0), c1 > c0);
  let theta = (f32(j) + fv) / f32(h) * PI;
  let phi = (f32(i) + fu) / f32(w) * 2.0 * PI;
  let st = sin(theta);
  var r: LightSample;
  r.dir = vec3f(st * cos(phi), st * sin(phi), cos(theta));
  r.dist = FAR;
  r.rad = envRadiance(r.dir);
  r.pdf = select(0.0, (m1 - m0) * (c1 - c0) * f32(w * h) / (2.0 * PI * PI * st), st > 1e-7);
  r.ok = r.pdf > 0.0;
  return r;
}
