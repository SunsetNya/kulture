// Niebla, humo y fuego en la GPU: las mismas fórmulas y los mismos números de muestreo que src/render/haze.ts. Solo se
// usa con HAZE; sin nada en el aire, el compilador lo quita todo.
// En `data`, a partir de S.haze: la niebla (8 números) y, detrás, HZ_STRIDE palabras por volumen (MED en haze.ts; la
// palabra 30 dice dónde empieza su rejilla, con cuatro celdas por palabra, y la 31, si brilla por su calor, dónde van sus HZ_STOPS colores y detrás
// la rejilla del calor).

const HZ_FOG = 8u;
const HZ_STRIDE = 32u;
const HZ_SIZE = 12u;
const HZ_SIGMA = 15u;
const HZ_G = 16u;
const HZ_MEAN = 17u;
const HZ_COLOR = 18u;
const HZ_GLOW = 21u;
const HZ_EDGE = 24u;
const HZ_N = 27u;
const HZ_GRID = 30u;
const HZ_HEAT = 31u;
const HZ_STOPS = 64u;
/// Tomas de densidad, como mucho, a lo largo de un tramo
const MAX_TAPS = 1024u;

var<private> hp: u32;
var<private> hs: u32;
var<private> hk: u32;
fn hazeSeed(pixel: u32, sample: u32, segment: u32) {
  hp = pixel ^ 0x6b43a9u;
  hs = sample;
  hk = segment * 4096u;
}
fn hazeRandom() -> f32 {
  let r = unit(hash3(hp, hs, hk));
  hk++;
  return r;
}

fn faded(x: f32) -> f32 { return select(1.0 - exp(-x), x * (1.0 - x * 0.5), x < 1e-3); }
fn unfade(x: f32) -> f32 {
  if (x < 1e-3) { return x * (1.0 + x * 0.5); }
  if (x < 1.0) { return -log(1.0 - x); }
  return 40.0;
}

// ---- niebla
/// Las dos partes de un tramo: por dentro de la capa y por encima, y el espesor óptico de cada una
struct FogSpan { u0: f32, u1: f32, e0: f32, e1: f32, tu: f32, te: f32 }
fn hasFog() -> bool { return F(S.haze) > 0.0; }
fn fogAt(z: f32) -> f32 {
  if (z < F(S.haze + 1u)) { return 0.0; }
  let above = z - F(S.haze + 2u);
  if (above <= 0.0) { return 1.0; }
  let H = F(S.haze + 3u);
  return select(0.0, exp(-above / H), H > 0.0);
}
fn fogSpan(oz: f32, dz: f32, a: f32, b: f32) -> FogSpan {
  let s0 = F(S.haze);
  let z0 = F(S.haze + 1u);
  let z1 = F(S.haze + 2u);
  let H = F(S.haze + 3u);
  var f = FogSpan(a, b, a, b, 0.0, 0.0);
  if (abs(dz) < 1e-7) {
    if (oz < z0 || oz > z1) { f.u1 = a; }
    if (oz <= z1) { f.e1 = a; }
  } else {
    let ta = (z0 - oz) / dz;
    let tb = (z1 - oz) / dz;
    f.u0 = max(a, min(ta, tb));
    f.u1 = max(f.u0, min(b, max(ta, tb)));
    if (dz > 0.0) { f.e0 = max(a, tb); } else { f.e1 = min(b, tb); }
    f.e1 = max(f.e0, f.e1);
  }
  f.tu = s0 * (f.u1 - f.u0);
  if (H > 0.0 && f.e1 > f.e0) {
    let s = s0 * fogAt(oz + dz * select(f.e1, f.e0, dz > 0.0));
    let k = abs(dz) / H;
    let x = k * (f.e1 - f.e0);
    f.te = select(s * (1.0 - exp(-x)) / k, s * (f.e1 - f.e0) * (1.0 - x * 0.5), x < 1e-3);
  }
  return f;
}
fn fogReach(f: FogSpan, oz: f32, dz: f32, tau: f32) -> f32 {
  let s0 = F(S.haze);
  let k = abs(dz) / F(S.haze + 3u);
  let flat = k * (f.e1 - f.e0) < 1e-6;
  if (dz >= 0.0) {
    if (tau < f.tu || !(f.te > 0.0)) { return min(f.u1, f.u0 + tau / s0); }
    let s = s0 * fogAt(oz + dz * f.e0);
    if (flat) { return min(f.e1, f.e0 + (tau - f.tu) / s); }
    return min(f.e1, f.e0 + unfade((tau - f.tu) * k / s) / k);
  }
  if (tau < f.te) {
    // Bajando hacia la capa: se mide desde abajo, que es donde hay densidad
    let s = s0 * fogAt(oz + dz * f.e1);
    let left = f.te - tau;
    if (flat) { return max(f.e0, f.e1 - left / s); }
    return max(f.e0, f.e1 - unfade(left * k / s) / k);
  }
  return min(f.u1, f.u0 + (tau - f.te) / s0);
}

// ---- volúmenes
fn medium(j: u32) -> u32 { return S.haze + HZ_FOG + j * HZ_STRIDE; }
/// El rayo dentro de la caja unidad de un volumen, el tramo que va por ella y la extinción máxima por metro (0 = no entra)
struct Inside { q: vec3f, a: f32, r: vec3f, b: f32, rate: f32 }
fn intoBox(o: u32, ro: vec3f, d: vec3f, a: f32, b: f32) -> Inside {
  var v: Inside;
  v.q = mulRows4(o, ro);
  v.r = vec3f(dot(F3(o), d), dot(F3(o + 4u), d), dot(F3(o + 8u), d));
  let i = safeInv(v.r);
  let ta = -v.q * i;
  let tb = (1.0 - v.q) * i;
  let lo = min(ta, tb);
  let hi = max(ta, tb);
  v.a = max(a, max(lo.x, max(lo.y, lo.z)));
  v.b = min(b, min(hi.x, min(hi.y, hi.z)));
  v.rate = select(0.0, F(o + HZ_SIGMA) * length(v.r * F3(o + HZ_SIZE)), v.b > v.a);
  return v;
}
fn cell(g: u32, i: u32) -> f32 { return f32((data[g + (i >> 2u)] >> ((i & 3u) * 8u)) & 255u); }
/// Densidad (0..1) a una distancia del rayo, interpolada entre las ocho celdas vecinas
fn tap(o: u32, v: Inside, t: f32) -> f32 {
  let q = tapIn(o, data[o + HZ_GRID], v, t);
  return q * q;
}
fn tapIn(o: u32, g: u32, v: Inside, t: f32) -> f32 {
  let n = vec3u(data[o + HZ_N], data[o + HZ_N + 1u], data[o + HZ_N + 2u]);
  let f = clamp((v.q + v.r * t) * vec3f(n) - 0.5, vec3f(0.0), vec3f(n - 1u));
  let c = min(vec3u(f), n - 1u);
  let w = f - vec3f(c);
  let sx = select(0u, 1u, c.x + 1u < n.x);
  let sy = select(0u, n.x, c.y + 1u < n.y);
  let sz = select(0u, n.x * n.y, c.z + 1u < n.z);
  let i = c.x + n.x * (c.y + n.y * c.z);
  let lo = mix(mix(cell(g, i), cell(g, i + sx), w.x), mix(cell(g, i + sy), cell(g, i + sy + sx), w.x), w.y);
  let hi = mix(mix(cell(g, i + sz), cell(g, i + sz + sx), w.x), mix(cell(g, i + sz + sy), cell(g, i + sz + sy + sx), w.x), w.y);
  return mix(lo, hi, w.z) / 255.0;
}

/// Parte de la luz que cruza un tramo sin chocar
fn hazeClear(ro: vec3f, d: vec3f, tMax: f32, fog: bool) -> f32 {
  var T = 1.0;
  if (fog && hasFog()) {
    let f = fogSpan(ro.z, d.z, 0.0, tMax);
    T = exp(-(f.tu + f.te));
  }
  for (var j = 0u; j < S.nMedia; j++) {
    if (T < 1e-3) { return 0.0; }
    let o = medium(j);
    let v = intoBox(o, ro, d, 0.0, tMax);
    if (!(v.rate > 0.0)) { continue; }
    var t = v.a;
    for (var k = 0u; k < MAX_TAPS && T >= 1e-3; k++) {
      t -= log(1.0 - hazeRandom()) / v.rate;
      if (t >= v.b) { break; }
      T *= 1.0 - tap(o, v, t);
    }
  }
  return T;
}

const COVER_STEPS = 32u;
/// Cuánto tapa el aire lo que hay detrás de un tramo, sumando la densidad a pasos iguales para que no quede grano
fn hazeCover(ro: vec3f, d: vec3f, tMax: f32) -> f32 {
  var tau = 0.0;
  if (hasFog()) {
    let f = fogSpan(ro.z, d.z, 0.0, tMax);
    tau = f.tu + f.te;
  }
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let v = intoBox(o, ro, d, 0.0, tMax);
    if (!(v.rate > 0.0)) { continue; }
    let dt = (v.b - v.a) / f32(COVER_STEPS);
    let first = v.a + hazeRandom() * dt;
    var sum = 0.0;
    for (var k = 0u; k < COVER_STEPS; k++) { sum += tap(o, v, first + f32(k) * dt); }
    tau += sum * dt * v.rate;
  }
  return 1.0 - exp(-tau);
}

const FIRE_STEPS = 160.0;
/// La luz que da lo que arde a lo largo de un tramo, sin lo que tapa el humo que tiene delante, a pasos de una celda más o menos
fn hazeFire(ro: vec3f, d: vec3f, tMax: f32) -> vec3f {
  var sum = vec3f(0.0);
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let heat = data[o + HZ_HEAT];
    if (heat == 0u) { continue; }
    let v = intoBox(o, ro, d, 0.0, tMax);
    if (!(v.rate > 0.0)) { continue; }
    let n = vec3f(f32(data[o + HZ_N]), f32(data[o + HZ_N + 1u]), f32(data[o + HZ_N + 2u]));
    let steps = clamp(ceil((v.b - v.a) * length(v.r * n) * 0.8), 8.0, FIRE_STEPS);
    let dt = (v.b - v.a) / steps;
    let long = length(v.r * F3(o + HZ_SIZE));
    let first = v.a + hazeRandom() * dt;
    var T = 1.0;
    if (v.a > 0.0) { T = 1.0 - hazeCover(ro, d, v.a); }
    for (var k = 0.0; k < steps && T > 1e-3; k += 1.0) {
      let t = first + k * dt;
      var s = 0.0;
      if (hasFog()) { s = F(S.haze) * fogAt(ro.z + d.z * t); }
      for (var i = 0u; i < S.nMedia; i++) {
        if (i == j) { s += v.rate * tap(o, v, t); continue; }
        let q = intoBox(medium(i), ro, d, 0.0, tMax);
        if (q.rate > 0.0 && t >= q.a && t <= q.b) { s += q.rate * tap(medium(i), q, t); }
      }
      let h = tapIn(o, heat + HZ_STOPS * 3u, v, t) * f32(HZ_STOPS - 1u);
      let out = exp(-s * dt);
      if (h > 0.0) {
        let i = min(HZ_STOPS - 2u, u32(h));
        sum += T * sqrt(out) * dt * long * mix(F3(heat + i * 3u), F3(heat + i * 3u + 3u), h - f32(i));
      }
      T *= out;
    }
  }
  return sum;
}

/// Dónde choca el rayo antes de tMax (t < 0 = no choca), el color de lo que toca y cuánto sigue hacia delante
struct Crash { t: f32, g: f32, color: vec3f }
fn hazeFlight(ro: vec3f, d: vec3f, tMax: f32) -> Crash {
  var best = tMax;
  var who = NONE;
  if (hasFog()) {
    let f = fogSpan(ro.z, d.z, 0.0, tMax);
    let tau = -log(1.0 - hazeRandom());
    if (tau < f.tu + f.te) {
      best = fogReach(f, ro.z, d.z, tau);
      who = S.nMedia;
    }
  }
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let v = intoBox(o, ro, d, 0.0, best);
    if (!(v.rate > 0.0)) { continue; }
    var t = v.a;
    for (var k = 0u; k < MAX_TAPS; k++) {
      t -= log(1.0 - hazeRandom()) / v.rate;
      if (t >= v.b) { break; }
      if (hazeRandom() < tap(o, v, t)) {
        best = t;
        who = j;
        break;
      }
    }
  }
  if (who == NONE) { return Crash(-1.0, 0.0, vec3f(0.0)); }
  if (who == S.nMedia) { return Crash(best, F(S.haze + 7u), F3(S.haze + 4u)); }
  return Crash(best, F(medium(who) + HZ_G), F3(medium(who) + HZ_COLOR));
}

fn phase(g: f32, c: f32) -> f32 {
  let q = 1.0 + g * g - 2.0 * g * c;
  return (1.0 - g * g) / (4.0 * PI * q * sqrt(q));
}
fn phaseCos(g: f32, u: f32) -> f32 {
  if (abs(g) < 1e-3) { return 1.0 - 2.0 * u; }
  let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * u);
  return clamp((1.0 + g * g - s * s) / (2.0 * g), -1.0, 1.0);
}

/// Lo que hay en un punto del rayo, por metro: la luz que desvía hacia la cámara y la que da él mismo
struct Air { scatter: vec3f, glow: vec3f }
fn hazeAt(ro: vec3f, d: vec3f, t: f32, c: f32) -> Air {
  var r = Air(vec3f(0.0), vec3f(0.0));
  if (hasFog()) { r.scatter = F3(S.haze + 4u) * (F(S.haze) * fogAt(ro.z + d.z * t) * phase(F(S.haze + 7u), c)); }
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let v = intoBox(o, ro, d, 0.0, FAR);
    if (!(v.rate > 0.0) || t < v.a || t > v.b) { continue; }
    let n = tap(o, v, t);
    r.scatter += F3(o + HZ_COLOR) * (v.rate * n * phase(F(o + HZ_G), c));
    r.glow += mix(F3(o + HZ_EDGE), F3(o + HZ_GLOW), n) * (v.rate * n);
  }
  return r;
}

// ---- en qué punto del tramo mirar la luz
/// Una luz con sitio vista desde un tramo: hasta dónde llega, por dónde pasa más cerca, entre qué ángulos y cuánto pesa
struct Arc { c0: f32, c1: f32, near: f32, mid: f32, w0: f32, w1: f32, w: f32 }
fn arcOf(i: u32, ro: vec3f, d: vec3f, a: f32, b: f32) -> Arc {
  let o = S.lights + i * LIGHT_STRIDE;
  let kind = lightType(o);
  var r = Arc(a, b, 0.0, 0.0, 0.0, 0.0, 0.0);
  if (kind == L_SUN) { return r; }
  let v = ro - LF3(o + 1u);
  let axis = LD3(o + 4u);
  let along = dot(v, d);
  let dn = dot(d, axis);
  let vn = dot(v, axis);
  let cone = kind == L_SPOT && LF(o + 18u) > 0.0;
  if (kind == L_AREA || cone) {
    // Solo lo que tiene delante
    if (dn > 1e-6) { r.c0 = max(r.c0, -vn / dn); }
    else if (dn < -1e-6) { r.c1 = min(r.c1, -vn / dn); }
    else if (!(vn > 0.0)) { return r; }
  }
  if (cone) {
    let k = LF(o + 18u) * LF(o + 18u);
    let A = dn * dn - k;
    let B = vn * dn - k * along;
    let C = vn * vn - k * dot(v, v);
    let D = B * B - A * C;
    if (abs(A) > 1e-6) {
      if (D <= 0.0) {
        if (A < 0.0) { return r; }
      } else {
        let q = sqrt(D);
        let lo = min((-B - q) / A, (-B + q) / A);
        let hi = max((-B - q) / A, (-B + q) / A);
        if (A < 0.0) {
          r.c0 = max(r.c0, lo);
          r.c1 = min(r.c1, hi);
        } else if (dn > 0.0) { r.c0 = max(r.c0, hi); }
        else { r.c1 = min(r.c1, lo); }
      }
    }
  }
  if (!(r.c1 > r.c0)) { return r; }
  r.mid = -along;
  let size = select(abs(LF(o + 17u)), 0.5 * sqrt(LF(o + 20u) * LF(o + 21u)), kind == L_AREA);
  r.near = max(max(length(v + d * r.mid), size), 1e-5);
  r.w0 = atan((r.c0 - r.mid) / r.near);
  r.w1 = atan((r.c1 - r.mid) / r.near);
  r.w = (lum(LF3(o + 13u)) + 1e-4) * LF(o + 16u) * (r.w1 - r.w0) / (select(4.0 * PI, PI, kind == L_AREA) * r.near);
  return r;
}

/// Un punto del tramo donde mirar la luz (t < 0 = no hay nada), su probabilidad por metro y el color medio de lo que cruza
struct Beam { t: f32, pdf: f32, tint: vec3f }
fn beamPoint(ro: vec3f, d: vec3f, tMax: f32, u: f32, v: f32) -> Beam {
  var total = 0.0;
  var a = FAR;
  var b = 0.0;
  var own = 0.0;
  var reach = 0.0;
  var tint = vec3f(0.0);
  let fog = hasFog();
  var f: FogSpan;
  var fw = 0.0;
  if (fog) {
    f = fogSpan(ro.z, d.z, 0.0, tMax);
    fw = faded(f.tu + f.te);
    if (fw > 0.0) {
      total = fw;
      reach = fw / F(S.haze);
      a = min(select(FAR, f.u0, f.tu > 0.0), select(FAR, f.e0, f.te > 0.0));
      b = max(select(0.0, f.u1, f.tu > 0.0), select(0.0, f.e1, f.te > 0.0));
      tint = fw * F3(S.haze + 4u);
    }
  }
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let m = intoBox(o, ro, d, 0.0, tMax);
    if (!(m.rate > 0.0)) { continue; }
    let s = m.rate * F(o + HZ_MEAN);
    let w = faded(s * (m.b - m.a));
    if (!(w > 0.0)) { continue; }
    total += w;
    reach += w / s;
    a = min(a, m.a);
    b = max(b, m.b);
    tint += w * F3(o + HZ_COLOR);
    own += (w / s) * 4.0 * dot(F3(o + HZ_GLOW), vec3f(1.0));
  }
  if (!(total > 0.0)) { return Beam(-1.0, 0.0, tint); }
  tint /= total;
  var far = S.envWeight;
  var lamps = 0.0;
  for (var i = 0u; i < S.nLights; i++) {
    let o = S.lights + i * LIGHT_STRIDE;
    if (lightType(o) == L_SUN) { far += lum(LF3(o + 13u)) * LF(o + 16u); }
    else { lamps += arcOf(i, ro, d, a, b).w; }
  }
  let share = select(0.0, 0.9 * lamps / (lamps + far * reach + own), lamps > 0.0);
  var t = -1.0;
  if (u < share) {
    var pick = u / share * lamps;
    for (var i = 0u; i < S.nLights; i++) {
      let r = arcOf(i, ro, d, a, b);
      if (!(r.w > 0.0)) { continue; }
      t = clamp(r.mid + r.near * tan(r.w0 + v * (r.w1 - r.w0)), r.c0, r.c1);
      pick -= r.w;
      if (pick < 0.0) { break; }
    }
  } else {
    var pick = (u - share) / (1.0 - share) * total;
    if (fw > 0.0) {
      t = fogReach(f, ro.z, d.z, unfade(v * fw));
      pick -= fw;
    }
    if (pick >= 0.0 || t < 0.0) {
      for (var j = 0u; j < S.nMedia; j++) {
        let o = medium(j);
        let m = intoBox(o, ro, d, 0.0, tMax);
        if (!(m.rate > 0.0)) { continue; }
        let s = m.rate * F(o + HZ_MEAN);
        let w = faded(s * (m.b - m.a));
        if (!(w > 0.0)) { continue; }
        t = min(m.b, m.a + unfade(v * w) / s);
        pick -= w;
        if (pick < 0.0) { break; }
      }
    }
  }
  // La probabilidad de haber caído ahí, por cualquiera de los caminos
  var p = 0.0;
  if (share > 0.0) {
    for (var i = 0u; i < S.nLights; i++) {
      let r = arcOf(i, ro, d, a, b);
      if (r.w > 0.0 && t >= r.c0 && t <= r.c1) { p += r.w * r.near / ((r.w1 - r.w0) * (r.near * r.near + (t - r.mid) * (t - r.mid))); }
    }
    p *= share / lamps;
  }
  var q = 0.0;
  if (fog) {
    let s = F(S.haze) * fogAt(ro.z + d.z * t);
    if (s > 0.0) {
      let g = fogSpan(ro.z, d.z, 0.0, t);
      q += s * exp(-(g.tu + g.te));
    }
  }
  for (var j = 0u; j < S.nMedia; j++) {
    let o = medium(j);
    let m = intoBox(o, ro, d, 0.0, tMax);
    if (!(m.rate > 0.0) || t < m.a || t > m.b) { continue; }
    let s = m.rate * F(o + HZ_MEAN);
    q += s * exp(-s * (t - m.a));
  }
  let pdf = p + (1.0 - share) * q / total;
  return Beam(select(-1.0, t, pdf > 0.0), pdf, tint);
}
