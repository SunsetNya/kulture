// El material físico en la GPU: las mismas fórmulas que src/render/bsdf.ts (pelusilla, barniz, reflejo, difuso, lámina
// translúcida, entrada al interior y vidrio). Direcciones en el marco de sombreado local (z = normal; y = la hebra).

const GGX_N = 32u;
const SHEEN_AT = 2048u; // detrás de la tabla GGX (32 × 32 × 2)
const SPECULAR = 1u;
const TRANSMIT = 2u;
const SUBSURFACE = 4u;
/// Se ha elegido un reflejo, sea o no nítido
const GLOSSY = 8u;
const COAT_IOR = 1.5;
const DIEL_AT = 3072u; // detrás de la de la pelusilla (32 × 32): una B por índice
const GLASS_AT = 12288u; // detrás de las 9 de los dieléctricos: lo que queda de la luz en un vidrio rugoso (16 × 16, por índice y por cara)
const FON1 = 0.287793409; // 1/2 − 2/(3π)
const FON2 = 0.072488212; // 2/3 − 28/(15π)

struct Bsdf {
  f0: vec3f, alpha: f32,
  k: vec3f, pSpec: f32,
  diff: vec3f, glass: f32,
  espec: vec3f, ior: f32,
  tint: vec3f, rough: f32,
  f90: f32, pDif: f32, ext: bool, aniso: bool,
  // Solo con `ext`: lo que atraviesa la lámina, lo que entra en el sólido, y las capas de encima
  back: vec3f, pBack: f32,
  inner: vec3f, pCoat: f32,
  sheen: vec3f, sheenRough: f32,
  top: vec3f, kBase: f32,
  axy: vec2f, aCoat: f32, kCoat: f32,
  coatRough: f32, difRough: f32,
  // Lámina fina: grosor en micras (0 = no hay) e índice
  film: f32, filmIor: f32,
  // Lo que hay de reflejo sin color
  kPlain: f32,
  // Una hebra de pelo: lo rugosa que es a lo ancho (0, no lo es), y por dónde de su ancho entra la luz (−1 a 1)
  strand: f32, off: f32,
}
struct Scatter { wi: vec3f, pdf: f32, weight: vec3f, flags: u32, ok: bool }

fn lambdaG(mu: f32, a2: f32) -> f32 {
  let m2 = mu * mu;
  return (-1.0 + sqrt(1.0 + a2 * (1.0 - m2) / m2)) * 0.5;
}
/// Energía del lóbulo especular con F0 = 0 (y) y con F0 = 1 (x + y), interpolada de la tabla
fn ggxAB(cosO: f32, rough: f32) -> vec2f {
  let x = clamp(cosO * 32.0 - 1.0, 0.0, 31.0);
  let y = clamp(rough * 31.0, 0.0, 31.0);
  let x0 = u32(x);
  let y0 = u32(y);
  let x1 = min(x0 + 1u, 31u);
  let y1 = min(y0 + 1u, 31u);
  let f = vec2f(x - f32(x0), y - f32(y0));
  let i00 = S.ggx + (y0 * GGX_N + x0) * 2u;
  let i10 = S.ggx + (y0 * GGX_N + x1) * 2u;
  let i01 = S.ggx + (y1 * GGX_N + x0) * 2u;
  let i11 = S.ggx + (y1 * GGX_N + x1) * 2u;
  return mix(mix(vec2f(F(i00), F(i00 + 1u)), vec2f(F(i10), F(i10 + 1u)), f.x), mix(vec2f(F(i01), F(i01 + 1u)), vec2f(F(i11), F(i11 + 1u)), f.x), f.y);
}
/// Lo que devuelve el lóbulo de un dieléctrico, sin compensar: su reflejo no es el de Schlick, que se queda corto. `ess`: A + B
fn dielectric(cosO: f32, rough: f32, ior: f32, ess: f32) -> f32 {
  var n = array<f32, 9>(1.02, 1.1, 1.2, 1.33, 1.5, 1.7, 2.0, 2.5, 3.5);
  var i = 0u;
  while (i < 7u && n[i + 1u] < ior) { i++; }
  let t = saturate((ior - n[i]) / (n[i + 1u] - n[i]));
  let x = clamp(cosO * 32.0 - 1.0, 0.0, 31.0);
  let y = clamp(rough * 31.0, 0.0, 31.0);
  let x0 = u32(x);
  let y0 = u32(y);
  let x1 = min(x0 + 1u, 31u);
  let y1 = min(y0 + 1u, 31u);
  let f = vec2f(x - f32(x0), y - f32(y0));
  let o = S.ggx + DIEL_AT + i * 1024u;
  let p = o + 1024u;
  let a = mix(mix(F(o + y0 * 32u + x0), F(o + y0 * 32u + x1), f.x), mix(F(o + y1 * 32u + x0), F(o + y1 * 32u + x1), f.x), f.y);
  let b = mix(mix(F(p + y0 * 32u + x0), F(p + y0 * 32u + x1), f.x), mix(F(p + y1 * 32u + x0), F(p + y1 * 32u + x1), f.x), f.y);
  let B = mix(a, b, t);
  let r = (ior - 1.0) / (ior + 1.0);
  return r * r * (ess - B) + B;
}
/// Lo que queda de la luz tras un solo rebote en un vidrio rugoso: se divide por ello, y así no se oscurece
fn glassKeeps(mu: f32, rough: f32, ior: f32, inside: bool) -> f32 {
  var n = array<f32, 5>(1.1, 1.33, 1.5, 1.8, 2.42);
  var i = 0u;
  while (i < 3u && n[i + 1u] < ior) { i++; }
  let t = saturate((ior - n[i]) / (n[i + 1u] - n[i]));
  let x = clamp(mu * 16.0 - 1.0, 0.0, 15.0);
  let y = clamp(rough * 15.0, 0.0, 15.0);
  let x0 = u32(x);
  let y0 = u32(y);
  let x1 = min(x0 + 1u, 15u);
  let y1 = min(y0 + 1u, 15u);
  let f = vec2f(x - f32(x0), y - f32(y0));
  let o = S.ggx + GLASS_AT + (i * 2u + select(0u, 1u, inside)) * 256u;
  let p = o + 512u;
  let a = mix(mix(F(o + y0 * 16u + x0), F(o + y0 * 16u + x1), f.x), mix(F(o + y1 * 16u + x0), F(o + y1 * 16u + x1), f.x), f.y);
  let b = mix(mix(F(p + y0 * 16u + x0), F(p + y0 * 16u + x1), f.x), mix(F(p + y1 * 16u + x0), F(p + y1 * 16u + x1), f.x), f.y);
  return mix(a, b, t);
}
/// Pelusilla: lóbulo «Charlie» (Estevez y Kulla) con la visibilidad de Neubelt
fn charlie(r: f32, hz: f32, nl: f32, nv: f32) -> f32 {
  let k = max(r, 0.07);
  let inv = 1.0 / (k * k);
  let D = (2.0 + inv) * pow(max(1.0 - hz * hz, 0.0078125), inv * 0.5) / (2.0 * PI);
  return D * min(1.0, 1.0 / (4.0 * (nl + nv - nl * nv)));
}
fn sheenAlbedo(cosO: f32, rough: f32) -> f32 {
  let x = clamp(cosO * 32.0 - 1.0, 0.0, 31.0);
  let y = clamp(rough * 31.0, 0.0, 31.0);
  let x0 = u32(x);
  let y0 = u32(y);
  let x1 = min(x0 + 1u, 31u);
  let y1 = min(y0 + 1u, 31u);
  let o = S.ggx + SHEEN_AT;
  let fx = x - f32(x0);
  return mix(mix(F(o + y0 * GGX_N + x0), F(o + y0 * GGX_N + x1), fx), mix(F(o + y1 * GGX_N + x0), F(o + y1 * GGX_N + x1), fx), y - f32(y0));
}
/// Difuso rugoso (EON, Portsmouth y otros, 2024): energía de una sola dispersión
fn eonE(mu: f32, r: f32) -> f32 {
  let m = 1.0 - mu;
  return (1.0 + r * m * (0.0571085289 + m * (0.491881867 + m * (-0.332181442 + m * 0.0714429953)))) / (1.0 + FON1 * r);
}

// ------------------------------------------------------------------ colores que no son pigmento (igual que src/render/thinfilm.ts)

/// Lo que suma un orden de interferencia a cada canal. `opd`: diferencia de caminos en micras
fn sensitivity(opd: f32, shift: vec3f) -> vec3f {
  let phase = 2.0 * PI * opd;
  let p2 = phase * phase;
  // Los números de Belcour y Barla, ya en micras y con las raíces hechas
  let v = vec3f(0.84659000, 1.00022189, 1.00112249) * cos(vec3f(1.681, 1.7953, 2.2084) * phase + shift) * exp(-p2 * vec3f(0.0043278, 0.0093046, 0.0066121));
  let x = v.x + 0.15386831 * cos(2.2399 * phase + shift.x) * exp(-p2 * 0.0045282);
  // Dividido por lo que da el blanco de igual energía: lo gris sale gris
  return vec3f(3.2404542 * x - 1.5371385 * v.y - 0.4985314 * v.z, -0.969266 * x + 1.8760108 * v.y + 0.041556 * v.z, 0.0556434 * x - 0.2040259 * v.y + 1.0572252 * v.z) / vec3f(1.2047843, 0.9483008, 0.9088427);
}
/// Lo que refleja el paso de un medio a otro. `a`, `b`: sus índices; `ca`, `cb`: los cosenos a cada lado
fn stepR(a: f32, ca: f32, b: vec3f, cb: vec3f) -> vec3f {
  let rs = (a * ca - b * cb) / (a * ca + b * cb);
  let rp = (b * ca - a * cb) / (b * ca + a * cb);
  return (rs * rs + rp * rp) * 0.5;
}
fn pow5(x: f32) -> f32 { let y = x * x; return y * y * x; }
/// Qué parte de la luz devuelve, por canal, una superficie con una lámina encima. `f0`: lo que devolvería sin ella, de frente
fn filmReflectance(c: f32, um: f32, ior: f32, f0: vec3f) -> vec3f {
  // Una lámina que se acaba no puede cambiar nada de golpe
  let n2 = 1.0 + (ior - 1.0) * smoothstep(0.0, 0.03, um);
  let c2sq = 1.0 - (1.0 - c * c) / (n2 * n2);
  if (c2sq < 0.0) { return vec3f(1.0); }
  let c2 = sqrt(c2sq);
  let R12 = stepR(1.0, c, vec3f(n2), vec3f(c2)).x;
  let T = 1.0 - R12;
  let opd = 2.0 * n2 * um * c2;
  let s = sqrt(clamp(f0, vec3f(0.0), vec3f(0.9999)));
  let n3 = (1.0 + s) / (1.0 - s);
  let R23 = stepR(n2, c2, n3, sqrt(max(vec3f(0.0), 1.0 - (1.0 - c * c) / (n3 * n3))));
  let phi = PI + select(vec3f(0.0), vec3f(PI), n3 < vec3f(n2));
  let k = clamp(R12 * R23, vec3f(1e-5), vec3f(0.9999));
  let Rs = T * T * R23 / (1.0 - k);
  let Cm = Rs - T;
  return clamp(R12 + Rs + 2.0 * (Cm * sqrt(k) * sensitivity(opd, phi) + Cm * k * sensitivity(2.0 * opd, 2.0 * phi)), vec3f(0.0), vec3f(1.0));
}

/// El índice de un vidrio para un color (nanómetros), con la ley de Cauchy
fn iorAt(n: f32, split: f32, wave: f32) -> f32 {
  let um = wave / 1000.0;
  return n + (n - 1.0) * split / 20.0 / 1.9102 * (1.0 / (um * um) - 2.8963);
}
fn lobe(x: f32, m: f32, a: f32, b: f32) -> f32 {
  let t = (x - m) / select(b, a, x < m);
  return exp(-0.5 * t * t);
}
/// Lo que pesa en cada canal un camino que se queda con ese color: de media, uno
const WAVE_K = vec3f(1.7037339, 2.6011045, 2.7574747);
fn waveWeight(w: f32) -> vec3f {
  let x = 1.056 * lobe(w, 599.8, 37.9, 31.0) + 0.362 * lobe(w, 442.0, 16.0, 26.7) - 0.065 * lobe(w, 501.1, 20.4, 26.2);
  let y = 0.821 * lobe(w, 568.8, 46.9, 40.5) + 0.286 * lobe(w, 530.9, 16.3, 31.1);
  let z = 1.217 * lobe(w, 437.0, 11.8, 36.0) + 0.681 * lobe(w, 459.0, 26.0, 13.8);
  return max(vec3f(3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.969266 * x + 1.8760108 * y + 0.041556 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z), vec3f(0.0)) * WAVE_K;
}

fn prepareBsdf(s: Surf, cosO: f32) -> Bsdf {
  var b: Bsdf;
  let mu = clamp(cosO, 1e-4, 1.0);
  b.ior = max(s.ior, 1.0001);
  b.ext = s.ext;
  b.kBase = 1.0;
  var level = 1.0;
  var wH = 0.0;
  var wC = 0.0;
  if (s.ext) {
    level = s.x[X_SPECULAR];
    b.difRough = s.difRough;
    let sh = s.x[X_SHEEN];
    if (sh > 0.0) {
      let e = sheenAlbedo(mu, s.sheenRough);
      let got = min(e, 1.0);
      b.sheen = s.sheen * select(sh, sh / e, e > 1.0);
      b.sheenRough = s.sheenRough;
      b.top = s.sheen * (sh * got);
      wH = lum(b.top);
      b.kBase = 1.0 - sh * got * maxc(s.sheen);
    }
    let coat = s.x[X_COAT];
    if (coat > 0.0) {
      b.coatRough = s.x[X_COATROUGH];
      let ac = ggxAB(mu, b.coatRough);
      let e = dielectric(mu, b.coatRough, COAT_IOR, ac.x + ac.y);
      b.kCoat = coat * b.kBase;
      b.kBase *= 1.0 - coat * e;
      wC = b.kCoat * e;
      b.top += wC;
      b.aCoat = max(b.coatRough * b.coatRough, 0.002);
    }
  }
  let r0 = (b.ior - 1.0) / (b.ior + 1.0);
  b.alpha = max(s.rough * s.rough, 0.002);
  var even = s.rough;
  if (s.ext && s.aniso > 0.0) {
    // Más rugoso a través de la hebra (x) y más liso a lo largo (y). La energía se mide con la rugosidad media
    let k = sqrt(1.0 - 0.9 * s.aniso);
    b.aniso = true;
    b.axy = vec2f(min(1.0, b.alpha / k), max(0.002, b.alpha * k));
    even = sqrt((b.axy.x + b.axy.y) * 0.5);
  }
  let ab = ggxAB(mu, even);
  let ess = ab.x + ab.y;
  let comp = select(0.0, 1.0 / ess - 1.0, ess > 1e-6);
  // El reflejo son dos: el del metal, con color, y el del dieléctrico, con su índice
  b.f90 = s.metallic;
  b.f0 = s.color * s.metallic;
  b.kPlain = (1.0 - s.metallic) * level;
  let front = r0 * r0 * b.kPlain;
  if (s.ext && s.x[X_FILM] > 0.0) {
    // Con una lámina fina, el reflejo es el suyo: visto desde aquí, como si de frente devolviera lo justo para dar eso a este ángulo
    b.film = s.x[X_FILM];
    b.filmIor = s.filmIor;
    let q = min(pow5(1.0 - mu), 0.999);
    b.f0 = max((filmReflectance(mu, b.film, b.filmIor, b.f0 + front) - q) / (1.0 - q), vec3f(0.0));
    b.f90 = 1.0;
    b.kPlain = 0.0;
  }
  var plain = 0.0;
  if (b.kPlain > 0.0) { plain = b.kPlain * dielectric(mu, even, b.ior, ess); }
  b.k = 1.0 + (b.f0 + select(0.0, front, b.kPlain > 0.0)) * comp;
  let e = min((b.f0 * ab.x + b.f90 * ab.y + plain) * b.k, vec3f(1.0));
  let under = (1.0 - e) * ((1.0 - s.metallic) * b.kBase);
  b.espec = e * b.kBase;
  b.diff = under * s.color;
  var wT = 0.0;
  var wX = 0.0;
  if (s.ext) {
    let tl = s.x[X_TRANSLUCENCY];
    let ss = s.x[X_SUBSURFACE];
    b.back = b.diff * tl;
    b.inner = under * ((1.0 - tl) * ss);
    b.diff *= (1.0 - tl) * (1.0 - ss);
    wT = lum(b.back);
    wX = lum(b.inner * s.color);
  }
  let wS = lum(b.espec);
  let wR = lum(b.diff) + wH;
  let sum = wS + wC + wR + wT + wX;
  let inv = select(0.0, 1.0 / sum, sum > 1e-9);
  b.pSpec = select(1.0, wS * inv, sum > 1e-9);
  b.pCoat = wC * inv;
  b.pDif = wR * inv;
  b.pBack = wT * inv;
  b.glass = (1.0 - s.metallic) * s.trans;
  b.tint = s.color;
  b.rough = s.rough;
  return b;
}
// ------------------------------------------------------------------ una hebra de pelo (Chiang y otros, 2016; Marschner y otros, 2003)
// Un cilindro de queratina con escamas inclinadas: la luz rebota en él (R, sin color), lo atraviesa (TT) o rebota dentro y vuelve (TRT), y lo que queda. El eje
// y del marco es la hebra. Gemelo de src/render/strand.ts, que explica las cuentas.

/// Lo que se inclinan las escamas: 2,5°. Seno y coseno de una, dos y cuatro veces
const TILT_S = vec3f(0.04361939, 0.08715574, 0.17364818);
const TILT_C = vec3f(0.99904822, 0.99619470, 0.98480775);

fn besselLog(x: f32) -> f32 {
  if (x > 12.0) { return x + 0.5 * (-log(2.0 * PI) - log(x) + 1.0 / (8.0 * x)); }
  let q = x * x * 0.25;
  var t = 1.0;
  var s = 1.0;
  for (var i = 1; i < 16; i++) { t *= q / f32(i * i); s += t; }
  return log(s);
}
/// Hacia dónde sale a lo largo de la hebra
fn strandM(cI: f32, cO: f32, sI: f32, sO: f32, v: f32) -> f32 {
  let a = besselLog(cI * cO / v) - sI * sO / v;
  if (v <= 0.1) { return exp(a - 1.0 / v + 0.6931 + log(1.0 / (2.0 * v))); }
  return exp(a) / (sinh(1.0 / v) * 2.0 * v);
}
fn logisticCdf(x: f32, s: f32) -> f32 { return 1.0 / (1.0 + exp(-x / s)); }
/// Hacia dónde sale alrededor de ella
fn strandN(dphi: f32, s: f32) -> f32 {
  let x = abs(dphi - 2.0 * PI * round(dphi / (2.0 * PI)));
  let e = exp(-x / s);
  return e / (s * (1.0 + e) * (1.0 + e)) / (logisticCdf(PI, s) - logisticCdf(-PI, s));
}
/// Lo que vale para una mirada: cuánto lleva cada camino y con qué anchura
struct Strand { a0: f32, a1: vec3f, a2: vec3f, a3: vec3f, p: vec4f, v: vec3f, s: f32, sO: f32, cO: f32, phiO: f32, turn: vec3f }
fn strandOf(b: Bsdf, wo: vec3f) -> Strand {
  var q: Strand;
  let bm = max(b.rough, 0.05);
  let bn = max(b.strand, 0.05);
  let vm = 0.726 * bm + 0.812 * bm * bm + 3.7 * pow(bm, 20.0);
  let v0 = max(vm * vm, 1e-4);
  q.v = vec3f(v0, 0.25 * v0, 4.0 * v0);
  q.s = 0.626657069 * (0.265 * bn + 1.194 * bn * bn + 5.372 * pow(bn, 22.0));
  q.sO = clamp(wo.y, -0.99999, 0.99999);
  q.cO = sqrt(1.0 - q.sO * q.sO);
  q.phiO = atan2(wo.z, wo.x);
  let h = b.off;
  let eta = b.ior;
  let cT = sqrt(1.0 - q.sO * q.sO / (eta * eta));
  let etap = sqrt(eta * eta - q.sO * q.sO) / q.cO;
  let sg = h / etap;
  let cg = sqrt(max(0.0, 1.0 - sg * sg));
  let gO = asin(h);
  let gT = asin(clamp(sg, -1.0, 1.0));
  q.turn = vec3f(-2.0 * gO, 2.0 * gT - 2.0 * gO + PI, 4.0 * gT - 2.0 * gO + 2.0 * PI);
  // El color pedido es el de una melena entera: de él sale lo que absorbe cada hebra
  let bn2 = bn * bn;
  let k = log(clamp(b.tint, vec3f(1e-3), vec3f(0.98))) / (5.969 - 0.215 * bn + 2.532 * bn2 - 10.73 * bn2 * bn + 5.574 * bn2 * bn2 + 0.245 * bn2 * bn2 * bn);
  let T = exp(-k * k * (2.0 * cg / cT));
  let f = fresnel(clamp(q.cO * sqrt(max(0.0, 1.0 - h * h)), 0.0, 1.0), eta);
  q.a0 = f;
  q.a1 = (1.0 - f) * (1.0 - f) * T;
  q.a2 = q.a1 * T * f;
  q.a3 = q.a2 * f * T / (1.0 - T * f);
  let w = vec4f(f, lum(q.a1), lum(q.a2), lum(q.a3));
  q.p = w / (w.x + w.y + w.z + w.w);
  return q;
}
/// El seno y el coseno con los que sale cada camino, por la inclinación de las escamas
fn strandTilt(q: Strand, i: u32) -> vec2f {
  if (i == 0u) { return vec2f(q.sO * TILT_C.y - q.cO * TILT_S.y, abs(q.cO * TILT_C.y + q.sO * TILT_S.y)); }
  if (i == 1u) { return vec2f(q.sO * TILT_C.x + q.cO * TILT_S.x, abs(q.cO * TILT_C.x - q.sO * TILT_S.x)); }
  if (i == 2u) { return vec2f(q.sO * TILT_C.z + q.cO * TILT_S.z, abs(q.cO * TILT_C.z - q.sO * TILT_S.z)); }
  return vec2f(q.sO, q.cO);
}
/// La mirada de ahora: se prepara una vez por golpe, y se pregunta por cada luz
var<private> LOCK: Strand;
fn evalStrand(q: Strand, wi: vec3f) -> vec4f {
  let sI = clamp(wi.y, -0.99999, 0.99999);
  let cI = sqrt(1.0 - sI * sI);
  let phi = atan2(wi.z, wi.x) - q.phiO;
  let t0 = strandTilt(q, 0u);
  let t1 = strandTilt(q, 1u);
  let t2 = strandTilt(q, 2u);
  let l0 = strandM(cI, t0.y, sI, t0.x, q.v.x) * strandN(phi - q.turn.x, q.s);
  let l1 = strandM(cI, t1.y, sI, t1.x, q.v.y) * strandN(phi - q.turn.y, q.s);
  let l2 = strandM(cI, t2.y, sI, t2.x, q.v.z) * strandN(phi - q.turn.z, q.s);
  let l3 = strandM(cI, q.cO, sI, q.sO, q.v.z) / (2.0 * PI);
  return vec4f(l0 * q.a0 + l1 * q.a1 + l2 * q.a2 + l3 * q.a3, dot(q.p, vec4f(l0, l1, l2, l3)));
}
fn sampleStrand(q: Strand, u: vec2f, u3in: f32) -> Scatter {
  var r: Scatter;
  // Por qué camino, y lo que sobra de esa suerte, para el giro
  var i = 0u;
  var u3 = min(u3in, 0.9999999);
  while (i < 3u && u3 >= q.p[i]) { u3 -= q.p[i]; i++; }
  u3 = clamp(u3 / max(q.p[i], 1e-9), 1e-6, 0.999999);
  let t = strandTilt(q, i);
  let v = select(q.v[min(i, 2u)], q.v.z, i == 3u);
  let c = 1.0 + v * log(max(u.x, 1e-5) + (1.0 - max(u.x, 1e-5)) * exp(-2.0 / v));
  let sI = clamp(-c * t.x + sqrt(max(0.0, 1.0 - c * c)) * cos(2.0 * PI * u.y) * t.y, -0.99999, 0.99999);
  let cI = sqrt(1.0 - sI * sI);
  var phi = 2.0 * PI * u3;
  if (i < 3u) {
    let lo = logisticCdf(-PI, q.s);
    let x = -q.s * log(1.0 / (u3 * (logisticCdf(PI, q.s) - lo) + lo) - 1.0);
    phi = q.turn[i] + clamp(x, -PI, PI);
  }
  let a = q.phiO + phi;
  r.wi = vec3f(cI * cos(a), sI, cI * sin(a));
  if (!(abs(r.wi.z) > 1e-6)) { return r; }
  let e = evalStrand(q, r.wi);
  if (!(e.w > 1e-9)) { return r; }
  r.weight = e.xyz / e.w;
  r.pdf = e.w;
  r.flags = select(GLOSSY, TRANSMIT, r.wi.z < 0.0);
  r.ok = r.weight.x == r.weight.x && r.weight.y == r.weight.y && r.weight.z == r.weight.z;
  return r;
}

fn lambda2(w: vec3f, a: vec2f) -> f32 {
  let q = a * w.xy;
  return (-1.0 + sqrt(1.0 + dot(q, q) / (w.z * w.z))) * 0.5;
}
/// f·|cos| (xyz) y pdf (w) de la parte opaca, con wo por encima. Por debajo solo llega algo si la lámina deja pasar luz
fn evalOpaque(b: Bsdf, wo: vec3f, wi: vec3f) -> vec4f {
  if (wi.z < 0.0) { return vec4f(b.back, b.pBack) * (-wi.z / PI); }
  let hv = wo + wi;
  let hl = length(hv);
  if (!(hl > 1e-7)) { return vec4f(0.0); }
  let h = hv / hl;
  let vh = clamp(dot(wo, h), 0.0, 1.0);
  let q = 1.0 - vh;
  let fc = q * q * q * q * q;
  var D: f32;
  var lv: f32;
  var ll: f32;
  if (b.aniso) {
    let e = vec3f(h.xy / b.axy, h.z);
    let dd = dot(e, e);
    D = 1.0 / (PI * b.axy.x * b.axy.y * dd * dd);
    lv = lambda2(wo, b.axy);
    ll = lambda2(wi, b.axy);
  } else {
    // 1 − h.z² por las componentes horizontales: con α pequeño, la resta directa en float32 no llega
    let a2 = b.alpha * b.alpha;
    let dd = a2 * h.z * h.z + h.x * h.x + h.y * h.y;
    D = a2 / (PI * dd * dd);
    lv = lambdaG(wo.z, a2);
    ll = lambdaG(wi.z, a2);
  }
  let spec = D / ((1.0 + lv + ll) * 4.0 * wo.z);
  let lam = wi.z / PI;
  var plain = 0.0;
  if (b.kPlain > 0.0) { plain = b.kPlain * fresnel(vh, b.ior); }
  let fr = b.k * (b.f0 + (b.f90 - b.f0) * fc + plain) * spec;
  let pdf = b.pSpec * D / ((1.0 + lv) * 4.0 * wo.z) + b.pDif * lam;
  if (!b.ext) { return vec4f(fr + b.diff * lam, pdf); }

  var f = fr * b.kBase;
  var p = pdf;
  if (b.difRough > 0.0) {
    let r = b.difRough;
    let s = dot(wo.xy, wi.xy);
    let AF = 1.0 / (1.0 + FON1 * r);
    let t = select(s, s / max(wi.z, wo.z), s > 0.0);
    let av = AF * (1.0 + FON2 * r);
    let ms = lam * max(1e-7, 1.0 - eonE(wo.z, r)) * max(1e-7, 1.0 - eonE(wi.z, r)) / max(1e-7, 1.0 - av);
    f += b.diff * (lam * AF * (1.0 + r * t) + ms * b.tint * av / (1.0 - b.tint * (1.0 - av)));
  } else { f += b.diff * lam; }
  if (b.kCoat > 0.0) {
    let a2 = b.aCoat * b.aCoat;
    let dd = a2 * h.z * h.z + h.x * h.x + h.y * h.y;
    let Dc = a2 / (PI * dd * dd);
    let cv = lambdaG(wo.z, a2);
    f += b.kCoat * fresnel(vh, COAT_IOR) * Dc / ((1.0 + cv + lambdaG(wi.z, a2)) * 4.0 * wo.z);
    p += b.pCoat * Dc / ((1.0 + cv) * 4.0 * wo.z);
  }
  if (maxc(b.sheen) > 0.0) { f += b.sheen * (charlie(b.sheenRough, h.z, wi.z, wo.z) * wi.z); }
  return vec4f(f, p);
}
/// Lo que de un reparto de la parte opaca es reflejo (el de la base y el del barniz): las mismas cuentas que evalOpaque
fn glossOf(b: Bsdf, wo: vec3f, wi: vec3f) -> vec3f {
  if (wi.z < 0.0 || !(wo.z > 0.0) || b.strand > 0.0) { return vec3f(0.0); }
  let h = normalize(wo + wi);
  let vh = clamp(dot(wo, h), 0.0, 1.0);
  var spec: f32;
  if (b.aniso) {
    let e = vec3f(h.xy / b.axy, h.z);
    let dd = dot(e, e);
    spec = 1.0 / (PI * b.axy.x * b.axy.y * dd * dd * (1.0 + lambda2(wo, b.axy) + lambda2(wi, b.axy)) * 4.0 * wo.z);
  } else {
    let a2 = b.alpha * b.alpha;
    let dd = a2 * h.z * h.z + h.x * h.x + h.y * h.y;
    spec = a2 / (PI * dd * dd * (1.0 + lambdaG(wo.z, a2) + lambdaG(wi.z, a2)) * 4.0 * wo.z);
  }
  var plain = 0.0;
  if (b.kPlain > 0.0) { plain = b.kPlain * fresnel(vh, b.ior); }
  var f = b.k * (b.f0 + (b.f90 - b.f0) * pow5(1.0 - vh) + plain) * spec;
  if (b.ext) {
    f *= b.kBase;
    if (b.kCoat > 0.0) {
      let a2 = b.aCoat * b.aCoat;
      let dd = a2 * h.z * h.z + h.x * h.x + h.y * h.y;
      f += b.kCoat * fresnel(vh, COAT_IOR) * a2 / (PI * dd * dd * (1.0 + lambdaG(wo.z, a2) + lambdaG(wi.z, a2)) * 4.0 * wo.z);
    }
  }
  return f;
}
/// Luz directa: solo la parte opaca (la luz que cruza un vidrio llega por el camino)
fn evalBsdf(b: Bsdf, wo: vec3f, wi: vec3f) -> vec4f {
  if (!(wo.z > 1e-6) || !(abs(wi.z) > 1e-6)) { return vec4f(0.0); }
  if (b.strand > 0.0) { return evalStrand(LOCK, wi); }
  return evalOpaque(b, wo, wi) * (1.0 - b.glass);
}

/// Normal de microfaceta visible desde v (Heitz 2018)
fn sampleVNDF(v: vec3f, alpha: f32, u: vec2f) -> vec3f {
  let vh = normalize(vec3f(alpha * v.xy, v.z));
  let lensq = dot(vh.xy, vh.xy);
  var t1 = vec3f(1.0, 0.0, 0.0);
  if (lensq > 1e-14) { t1 = vec3f(-vh.y, vh.x, 0.0) / sqrt(lensq); }
  let t2 = cross(vh, t1);
  let r = sqrt(u.x);
  let phi = 2.0 * PI * u.y;
  let a = r * cos(phi);
  let s = 0.5 * (1.0 + vh.z);
  let b = (1.0 - s) * sqrt(max(0.0, 1.0 - a * a)) + s * r * sin(phi);
  let n = a * t1 + b * t2 + sqrt(max(0.0, 1.0 - a * a - b * b)) * vh;
  return normalize(vec3f(alpha * n.xy, max(n.z, 0.0)));
}

fn sampleGlass(b: Bsdf, wo0: vec3f, u: vec2f, u3: f32, thin: bool) -> Scatter {
  var r: Scatter;
  // Se trabaja del lado del rayo (z > 0) y al final se deshace el volteo
  let inside = wo0.z < 0.0;
  let sgn = select(1.0, -1.0, inside);
  let wo = vec3f(wo0.xy, abs(wo0.z));
  let a2 = b.alpha * b.alpha;
  let h = sampleVNDF(wo, b.alpha, u);
  let c = dot(wo, h);
  if (!(c > 0.0)) { return r; }
  let ni = select(1.0, b.ior, inside);
  let nt = select(b.ior, 1.0, inside);
  let eta = ni / nt;
  let sin2 = eta * eta * (1.0 - c * c);
  var Fr = 1.0;
  var ct = 0.0;
  if (thin) {
    let ct2 = sqrt(1.0 - (1.0 - c * c) / (b.ior * b.ior));
    let rs = (c - b.ior * ct2) / (c + b.ior * ct2);
    let rp = (b.ior * c - ct2) / (b.ior * c + ct2);
    let r1 = (rs * rs + rp * rp) * 0.5;
    Fr = 2.0 * r1 / (1.0 + r1);
  } else if (sin2 < 1.0) {
    ct = sqrt(1.0 - sin2);
    let rs = (ni * c - nt * ct) / (ni * c + nt * ct);
    let rp = (nt * c - ni * ct) / (nt * c + ni * ct);
    Fr = (rs * rs + rp * rp) * 0.5;
  }
  // Con una lámina fina encima, cada canal devuelve lo suyo. Desde dentro es lo mismo que desde fuera por el otro lado del rayo; y una
  // lámina de vidrio con ella es la lámina sola, en el aire: una pompa
  var tone = vec3f(1.0);
  var pass0 = vec3f(1.0);
  if (b.film > 0.0 && (thin || sin2 < 1.0)) {
    let q = (b.ior - 1.0) / (b.ior + 1.0);
    let R = filmReflectance(select(c, ct, inside && !thin), b.film, b.filmIor, vec3f(select(q * q, 0.0, thin)));
    Fr = clamp(lum(R), 0.02, 0.98);
    tone = R / Fr;
    pass0 = (1.0 - R) / (1.0 - Fr);
  }
  let lv = lambdaG(wo.z, a2);
  var whole = 1.0;
  if (!thin && b.rough > 0.05) { whole = 1.0 / glassKeeps(wo.z, b.rough, b.ior, inside); }
  if (u3 < Fr) {
    let l = 2.0 * c * h - wo;
    if (!(l.z > 1e-6)) { return r; }
    r.wi = vec3f(l.xy, l.z * sgn);
    r.weight = tone * (whole * (1.0 + lv) / (1.0 + lv + lambdaG(l.z, a2)));
    r.flags = SPECULAR;
  } else {
    var l = -wo;
    var w = 1.0;
    if (!thin) {
      l = -eta * wo + (eta * c - ct) * h;
      w = whole * (1.0 + lv) / (1.0 + lv + lambdaG(max(-l.z, 1e-6), a2));
    }
    if (!(l.z < -1e-6)) { return r; }
    r.wi = vec3f(l.xy, l.z * sgn);
    r.weight = pass0 * w * sqrt(b.tint);
    r.flags = SPECULAR | TRANSMIT;
  }
  r.pdf = 0.0;
  r.ok = true;
  return r;
}

/// Lo mismo con rugosidades distintas en x e y: se estira la dirección, se elige y se deshace en la normal
fn sampleVNDF2(v: vec3f, a: vec2f, u: vec2f) -> vec3f {
  let h = sampleVNDF(vec3f(a * v.xy, v.z), 1.0, u);
  return normalize(vec3f(a * h.xy, h.z));
}

/// Elige por dónde sigue el camino. pdf 0 = dirección imposible de acertar desde una luz (vidrio, entrar en el sólido)
fn sampleBsdf(b: Bsdf, wo: vec3f, u: vec2f, u3in: f32, thin: bool) -> Scatter {
  var r: Scatter;
  var u3 = u3in;
  if (!(abs(wo.z) > 1e-6)) { return r; }
  if (b.strand > 0.0) { return sampleStrand(LOCK, u, u3); }
  if (u3 < b.glass) { return sampleGlass(b, wo, u, u3 / b.glass, thin); }
  if (wo.z < 0.0) { return r; }
  u3 = select(0.0, (u3 - b.glass) / (1.0 - b.glass), b.glass < 1.0);
  if (u3 < b.pSpec + b.pCoat) {
    var h: vec3f;
    if (u3 >= b.pSpec) {
      h = sampleVNDF(wo, b.aCoat, u);
      r.flags = select(GLOSSY, GLOSSY | SPECULAR, b.coatRough < 0.2);
    } else {
      if (b.aniso) { h = sampleVNDF2(wo, b.axy, u); } else { h = sampleVNDF(wo, b.alpha, u); }
      r.flags = select(GLOSSY, GLOSSY | SPECULAR, b.rough < 0.2);
    }
    r.wi = 2.0 * dot(wo, h) * h - wo;
    if (!(r.wi.z > 1e-6)) { return r; }
  } else {
    let k = sqrt(u.x);
    let phi = 2.0 * PI * u.y;
    r.wi = vec3f(k * cos(phi), k * sin(phi), sqrt(max(0.0, 1.0 - u.x)));
    if (!(r.wi.z > 1e-6)) { return r; }
    if (b.ext && u3 >= b.pSpec + b.pCoat + b.pDif) {
      r.wi.z = -r.wi.z;
      r.flags = TRANSMIT;
      let q0 = b.pSpec + b.pCoat + b.pDif + b.pBack;
      if (u3 >= q0 && q0 < 1.0) {
        // La luz entra: el camino la hace rebotar por dentro hasta que sale. El color lo pone ese paseo
        r.weight = b.inner / (1.0 - q0);
        r.pdf = 0.0;
        r.flags = TRANSMIT | SUBSURFACE;
        r.ok = true;
        return r;
      }
    }
  }
  let e = evalOpaque(b, wo, r.wi);
  if (!(e.w > 1e-12)) { return r; }
  r.weight = e.xyz / e.w;
  r.pdf = e.w * (1.0 - b.glass);
  r.ok = r.weight.x == r.weight.x && r.weight.y == r.weight.y && r.weight.z == r.weight.z;
  return r;
}

/// Lo que la superficie devuelve en total: con esto se separa la luz del color para filtrar el ruido
fn albedoOf(b: Bsdf) -> vec3f { if (b.strand > 0.0) { return b.tint + 0.03; } return (1.0 - b.glass) * (b.espec + b.diff + b.back + b.inner * b.tint + b.top) + b.glass + 1e-3; }
