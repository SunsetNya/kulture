// El pintor: la misma rejilla que el dibujante (draw.wgsl), pero cada punto se pinta como en el fondo de un anime de verano. La luz del sol, con su sombra de verdad y
// el borde templado; la sombra, del color del cielo; lo que está en un hueco, más hondo; lo lejano, hundido en el azul; el agua, con lo que refleja y lo que deja ver; y
// donde no hay nada, la lámina del cielo (sky.wgsl). Quien lo lleva es src/draw/easel.ts.

struct Paint {
  // Por lo que se multiplica lo que está a la sombra, y lo blando que es el paso de la luz a la sombra
  shade: vec3f, soft: f32,
  // Lo que llega del cielo y del suelo a lo que está a la sombra; metros en los que lo lejano se hunde, y cuánto como mucho
  over: vec3f, hazeAt: f32,
  under: vec3f, hazeMost: f32,
  // El borde de la luz; cuánto oscurece un hueco y hasta dónde se mira
  warm: vec3f, ao: f32,
  sunColor: vec3f, aoFar: f32,
  skyW: u32, skyH: u32, skyLow: f32, time: f32,
  // Ojo de pez: radianes que abarca de alto (0: la lente de siempre). Lo que cambia el color a manchas. Las chispas del agua
  fish: f32, mottle: f32, glint: f32, haze0: f32,
  hazeColor: vec3f, gap0: f32,
  // Ondas en el agua: [x, y, segundo en que nacen, fuerza]
  rings: array<vec4f, 8>,
}
@group(0) @binding(12) var<storage, read> heaven: array<u32>;
@group(0) @binding(13) var<uniform> P: Paint;

// Lo que la pluma dice de más (PEN en src/draw/draw.ts)
const OWN_SHADE = 4u;
const WATER = 8u;
const Q_SOFT = 23u;
const Q_THROUGH = 24u;
const Q_THROUGH_FORCE = 27u;
const Q_MIRROR = 28u;
const Q_WAVE = 29u;
const Q_HIGH = 30u;
const Q_CLEAR = 31u;
const Q_DEEP = 32u;
const Q_FOAM = 35u;
const Q_GLASS = 36u;
const Q_FLUFF = 37u;
const Q_SHEEN = 38u;
const Q_GLOW = 39u;

fn unpack9(q: u32) -> vec3f { return vec3f(f32(q & 511u), f32((q >> 9u) & 511u), f32((q >> 18u) & 511u)) * exp2(f32(q >> 27u) - 24.0); }
fn skyTap(x: i32, y: i32) -> vec3f { return unpack9(heaven[u32(clamp(y, 0, i32(P.skyH) - 1)) * P.skyW + u32((x + i32(P.skyW)) % i32(P.skyW))]); }
fn skyAt(d: vec3f) -> vec3f {
  let u = (atan2(d.x, d.y) + PI) / (2.0 * PI) * f32(P.skyW) - 0.5;
  let v = (PI * 0.5 - asin(clamp(d.z, -1.0, 1.0))) / (PI * 0.5 - P.skyLow) * f32(P.skyH) - 0.5;
  let x = i32(floor(u));
  let y = i32(floor(v));
  let f = vec2f(u - floor(u), v - floor(v));
  return mix(mix(skyTap(x, y), skyTap(x + 1, y), f.x), mix(skyTap(x, y + 1), skyTap(x + 1, y + 1), f.x), f.y);
}

fn sightFor(gx: f32, gy: f32) -> Sight {
  if (P.fish <= 0.0) { return sightAt(gx, gy); }
  let tall = f32(S.height) * f32(D.fine);
  let q = vec2f((gx - 0.5 * f32(D.gw)) / (0.5 * tall), 1.0 - gy / tall * 2.0);
  let r = length(q);
  let a = r * P.fish * 0.5;
  let k = select(sin(a) / r, P.fish * 0.5, r < 1e-5);
  return Sight(S.eye, normalize(S.fwd * cos(a) + (S.right * q.x + S.up * q.y) * k));
}

fn hash1(p: vec2i, s: u32) -> f32 { return unit(hash3(u32(p.x), u32(p.y), s)); }
/// Ruido suave y su pendiente
fn swell(p: vec2f, s: u32) -> vec3f {
  let i = vec2i(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = hash1(i, s);
  let b = hash1(i + vec2i(1, 0), s);
  let c = hash1(i + vec2i(0, 1), s);
  let d = hash1(i + vec2i(1, 1), s);
  return vec3f(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y, du * (vec2f(b - a, c - a) + (a - b - c + d) * u.yx));
}
/// Bordes entre celdas: la red de luz del fondo y los encajes de la espuma (0 en el centro, 1 en el borde)
fn lace(p: vec2f, s: u32) -> f32 {
  let i = vec2i(floor(p));
  let f = p - floor(p);
  var a = 9.0;
  var b = 9.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let o = vec2i(x, y);
      let h = vec2f(hash1(i + o, s), hash1(i + o, s + 7u));
      let w = 0.5 + 0.38 * sin(P.time * 1.1 + 6.28 * h);
      let e = length(vec2f(o) + w - f);
      if (e < a) { b = a; a = e; } else if (e < b) { b = e; }
    }
  }
  return 1.0 - clamp((b - a) * 2.2, 0.0, 1.0);
}

var<private> PIX: u32;
var<private> SUB: u32;
var<private> SUN: vec3f;
// Se está mirando el fondo del agua: la superficie no le hace sombra
var<private> WET: bool = false;

/// Cuánto sol llega a un punto del fondo, a través del agua
fn sunUnder(from0: vec3f) -> f32 {
  var ro = from0;
  for (var i = 0u; i < 4u; i++) {
    let h = intersect(ro, SUN, FAR);
    if (h.tri == NONE) { return 1.0; }
    let hit = strike(h);
    let o = pen[hit.obj * 2u] + ((hit.face.word >> 16u) & 0xffu) * PEN_STRIDE;
    if ((pen[o + 20u] & WATER) == 0u && pf(o + Q_GLASS) <= 0.0) { return 0.0; }
    ro = hit.p + SUN * max(2e-6 * (1.0 + maxc(abs(hit.p))), 1e-5);
  }
  return 1.0;
}

/// Lo lejano se hunde en el azul del horizonte. No en lo que tenga justo detrás: una nube baja dejaría una raya blanca en el mar, del horizonte hacia abajo
fn hazed(c: vec3f, far: f32) -> vec3f {
  if (P.hazeAt <= 0.0) { return c; }
  let k = P.hazeMost * (1.0 - exp(-max(0.0, far - P.haze0) / P.hazeAt));
  return mix(c, P.hazeColor, k);
}

/// El punto, llevado a la superficie curva que imitan sus triángulos: desde el plano de uno, la sombra del de al lado sale a escalones
fn roundSpot(hit: Strike, n: vec3f) -> vec3f {
  let f = hit.face;
  let turn = select(-1.0, 1.0, dot(hit.w.x * f.n0 + hit.w.y * f.n1 + hit.w.z * f.n2, n) > 0.0);
  let a = hit.p - f.v0;
  let b = a - f.e1;
  let c = a - f.e2;
  return hit.p - turn * (hit.w.x * min(0.0, turn * dot(a, f.n0)) * f.n0 + hit.w.y * min(0.0, turn * dot(b, f.n1)) * f.n1 + hit.w.z * min(0.0, turn * dot(c, f.n2)) * f.n2);
}
/// El tono de un punto. `full`: con los huecos y la penumbra; lo que solo se ve reflejado va más simple
fn toneOf(hit: Strike, worn: Worn, n0: vec3f, g: vec3f, rd: vec3f, o: u32, full: bool) -> vec3f {
  let kind = pen[o + 20u];
  var c = worn.s.color;
  if ((kind & FLAT) != 0u) { return c + worn.s.emit; }
  let n = normalize(n0 + vec3f(0.0, 0.0, 1.0) * pf(o + Q_FLUFF) * 2.0);
  if (P.mottle > 0.0) {
    // Ningún pintor da un color liso: a manchas, algo más cálido o más frío
    let m = noise3(hit.p * 2.3, 5u) + 0.5 * noise3(hit.p * 7.1, 9u);
    c *= vec3f(1.0) + P.mottle * m * vec3f(0.5, 0.28, -0.35) + P.mottle * 0.5 * noise3(hit.p * 1.1 + 31.0, 3u);
    c = max(c, vec3f(0.0));
  }
  var soft = pf(o + Q_SOFT);
  if (soft < 0.0) { soft = P.soft; }
  soft = max(soft, 0.002);
  let cut = pf(o + 3u);
  let nl = dot(n, SUN);
  let raw = smoothstep(cut - soft, cut + soft, nl);
  let leaf = pf(o + Q_THROUGH_FORCE);
  let back = dot(n0, SUN) <= 0.0;
  let lift = D.lift * (1.0 + 0.2 * maxc(abs(hit.p)) * 0.01);
  var open = 1.0;
  if ((kind & UNSHADED) == 0u && (raw > 0.0 || leaf > 0.0)) {
    let out = select(roundSpot(hit, n0) + n0 * lift, hit.p - g * lift, back) + SUN * lift;
    if (WET) { open = sunUnder(out); } else { open = maxc(visibility(out, SUN, FAR, false, 0u)); }
  }
  var lit = raw * open;
  if (back && leaf <= 0.0 && pf(o + Q_FLUFF) <= 0.0) { lit = 0.0; }
  // El hueco: lo que se ve del cielo desde ahí
  var air = 1.0;
  if (full && P.ao > 0.0) {
    var seen = 0.0;
    let t = tangentOf(g);
    let b = cross(g, t);
    for (var i = 0u; i < 2u; i++) {
      let u = sample2D(PIX, SUB * 2u + i, 11u);
      let r = sqrt(u.x);
      let d = normalize(t * (r * cos(6.2831853 * u.y)) + b * (r * sin(6.2831853 * u.y)) + g * sqrt(max(0.02, 1.0 - u.x)));
      seen += maxc(visibility(hit.p + g * lift, d, P.aoFar, false, 0u));
    }
    air = mix(1.0 - P.ao, 1.0, 0.5 * seen);
  }
  let around = mix(P.under, P.over, 0.5 + 0.5 * n.z) * air;
  let tone = select(P.shade, pf3(o), (kind & OWN_SHADE) != 0u);
  var dark = c * tone * around * D.dusk;
  let deep = pf(o + 7u);
  if (deep > -1.5) { dark = mix(c * pf3(o + 4u) * around, dark, smoothstep(deep - soft, deep + soft, nl)); }
  let half0 = normalize(SUN - rd);
  let shine0 = smoothstep(-soft, soft, dot(n, half0) - pf(o + 11u));
  let bright = mix(c, c * pf3(o + 8u), shine0) * P.sunColor * mix(1.0, air, 0.35) + 0.1 * dark;
  var col = mix(dark, bright, lit);
  // El filo entre la luz y la sombra se enciende: un poco más vivo y más cálido que las dos
  let rimBand = 4.0 * raw * (1.0 - raw) * open;
  col = mix(col, c * P.warm, 0.55 * rimBand);
  // Una hoja con el sol detrás se pinta de verde claro: la luz la atraviesa
  if (leaf > 0.0) { col = mix(col, c * pf3(o + Q_THROUGH) * P.sunColor, leaf * open * (1.0 - raw) * smoothstep(0.0, 0.5, -nl + 0.25)); }
  let wide = pf(o + 15u);
  if (wide > 0.0 && D.rimForce > 0.0) {
    let on = smoothstep(-0.02, 0.02, 1.0 - abs(dot(n, rd)) - (1.0 - wide)) * smoothstep(-0.02, 0.02, dot(n, D.rim) - 0.15);
    col = mix(col, pf3(o + 12u), on * D.rimForce);
  }
  return col + worn.s.emit;
}

/// Lo que se ve al final de otro rayo: un reflejo, o el fondo del agua. `t`: a qué distancia
struct Glance { c: vec3f, t: f32 }
fn glance(from0: vec3f, rd: vec3f, miss: bool) -> Glance {
  var ro = from0;
  var gone = 0.0;
  for (var i = 0u; i < 6u; i++) {
    let h = intersect(ro, rd, FAR);
    if (h.tri == NONE) { break; }
    let hit = strike(h);
    let worn = dress(hit);
    let slot = (hit.face.word >> 16u) & 0xffu;
    let o = pen[hit.obj * 2u] + slot * PEN_STRIDE;
    if (worn.s.opacity < 0.5 || pf(o + Q_GLASS) > 0.0 || (pen[o + 20u] & WATER) != 0u) {
      ro = hit.p + rd * max(2e-6 * (1.0 + maxc(abs(hit.p))), 1e-5);
      gone += h.t;
      continue;
    }
    var g = hit.g;
    var n = worn.n;
    if (dot(rd, g) > 0.0) { g = -g; n = -n; }
    let far = gone + h.t;
    return Glance(toneOf(hit, worn, n, g, rd, o, false), far);
  }
  if (miss) { return Glance(skyAt(rd), FAR); }
  return Glance(vec3f(0.0), FAR);
}

fn waterAt(p: vec3f, rd: vec3f, o: u32, base: vec3f, g: vec3f, foot: f32) -> vec3f {
  let size = max(0.01, pf(o + Q_WAVE));
  let high = pf(o + Q_HIGH);
  // Las ondas: cuatro tamaños que corren cada uno por su lado. Las que ya no caben en un punto se quedan en brillo
  var slope = vec2f(0.0);
  var q = p.xy / size;
  var k = 1.0;
  var run = vec2f(0.31, 0.17);
  for (var i = 0u; i < 5u; i++) {
    let s = swell(q * k + run * P.time * sqrt(k) + f32(i) * 17.0, 21u + i);
    slope += s.yz * smoothstep(1.6, 0.4, foot * k / size) * (0.62 / sqrt(k));
    k *= 2.17;
    run = vec2f(-run.y, run.x) * 1.2;
  }
  // Lo que ya no cabe en el punto no se pierde: esparce lo que refleja
  let lost = smoothstep(0.3, 2.5, foot / size);
  let jig = sample2D(PIX, SUB, 17u) - 0.5;
  slope = (slope + jig * vec2f(1.1, 1.1) * lost) * high;
  for (var i = 0u; i < 8u; i++) {
    let r = P.rings[i];
    let age = P.time - r.z;
    if (r.w <= 0.0 || age <= 0.0) { continue; }
    let d = p.xy - r.xy;
    let l = length(d);
    let front = 0.55 * age;
    let w = sin((l - front) * 34.0) * exp(-6.0 * abs(l - front * 0.72)) * exp(-0.9 * age) * r.w;
    slope += d / max(l, 1e-3) * w;
  }
  var up = normalize(g + vec3f(-slope, 0.0));
  if (dot(up, rd) > -0.02) { up = normalize(up - rd * (dot(up, rd) + 0.02)); }
  var R = reflect(rd, up);
  // Una onda que mira hacia abajo devuelve lo que devolvería la de al lado: sin esto, a lo lejos todo reflejaría la misma raya de cielo
  let tall = sample2D(PIX, SUB, 19u);
  R.z = abs(R.z) + 0.02 + 0.7 * lost * tall.x * tall.x;
  R = vec3f(R.xy + 0.5 * lost * (tall.y - 0.5) * vec2f(R.y, -R.x), R.z);
  R = normalize(R);
  let lift = 1e-4 + 2e-6 * maxc(abs(p));
  let top = glance(p + g * max(lift, D.lift), R, true);
  let mirror = pf(o + Q_MIRROR);
  let f = mirror + max(0.0, pf(o + Q_SHEEN) - mirror) * pow(1.0 - clamp(dot(-rd, up), 0.0, 1.0), 4.0);
  let clear = pf(o + Q_CLEAR);
  let deep = pf3(o + Q_DEEP);
  var under = deep;
  var foam = 0.0;
  if (clear > 0.0) {
    let into = refract(rd, up, 0.75);
    WET = true;
    let low = glance(p - g * max(lift, D.lift), into, false);
    WET = false;
    if (low.t < FAR) {
      // Lo hondo que es ahí, y solo un poco lo que recorre la mirada: a lo lejos también se ve el arrecife, como en un cuadro
      let thick = low.t * abs(into.z);
      let run2 = thick * 1.2 + min(low.t - thick, 2.0 * thick) * 0.25;
      let keep = exp(-run2 / clear * vec3f(2.1, 0.62, 0.42));
      // La red de luz que baila en el fondo
      let net = mix(0.22, pow(lace(p.xy / size * 0.8 + slope * 0.6, 91u), 3.0), smoothstep(0.5, 0.08, foot / size)) * exp(-run2 / clear);
      under = low.c * keep * base * (1.0 + pf(o + Q_GLOW) * (0.35 + 0.7 * net)) + deep * (1.0 - keep.y);
      let edge = pf(o + Q_FOAM);
      if (edge > 0.0) {
        let wob = swell(p.xy / size * 0.9 + vec2f(P.time * 0.2, 0.0), 61u).x + 0.5 * swell(p.xy / size * 3.1, 62u).x;
        let on = 1.0 - smoothstep(0.35 * edge, edge * (0.5 + wob), thick);
        foam = clamp(on * smoothstep(0.25, 0.75, lace(p.xy / size * 1.7 + 4.0, 95u) + 1.1 * (1.0 - thick / edge)), 0.0, 1.0);
      }
    }
  }
  var col = mix(under, top.c, clamp(f, 0.0, 1.0));
  col = mix(col, vec3f(0.95, 0.99, 1.0), foam);
  if (P.glint > 0.0) {
    // Chispas de sol: puntos sueltos, muy blancos, donde una onda lo devuelve
    // De un tamaño fijo a cada tramo de distancia: si creciera sin parar, cada chispa se alargaría hacia el fondo
    let cell = p.xy / max(min(size * 0.45, 0.05), exp2(ceil(log2(FOOT * f32(D.fine) * 2.6))));
    let i = vec2i(floor(cell));
    let h = hash1(i, 71u + u32(floor(P.time * 7.0 + 9.0 * hash1(i, 70u))));
    let near0 = pow(max(dot(normalize(reflect(rd, normalize(g + vec3f(-slope * 0.5, 0.0)))), SUN), 0.0), 9.0) + 0.13;
    let d = length(cell - floor(cell) - 0.5);
    col += P.sunColor * 2.6 * P.glint * step(1.0 - 0.34 * near0, h) * smoothstep(0.42, 0.12, d);
  }
  return col;
}

// Con cuatro puntos por lado no se pintan los dieciséis de cada píxel. Primero, cuatro: uno por fila y por columna (picture, en su paso SOW). `spread` mira los otros doce:
// si los cuatro cuentan lo mismo los rellena, y si no los apunta en una lista. `glean` busca qué hay en cada uno de la lista: si es algo que ya se pintó en ese píxel vale
// su color, y si no pasa a otra lista, que es lo único que se pinta entero (picture, LAST). Van en listas porque la tarjeta trabaja por grupos: con huecos no se gana nada.
// Las listas viven en `seeds`, que hasta la tinta no hace falta: grupos y cuántos de una (0 y 3) y de otra (4 y 7), y desde la 16, los sitios
@group(0) @binding(11) var<storage, read_write> queue: array<atomic<u32>>;
const EVERY = 0u;
const SOW = 1u;
const LAST = 2u;
const ROOK = array<u32, 4>(1u, 3u, 0u, 2u);
/// Dónde cae la fila cero de la franja dentro de su píxel
fn slip() -> u32 { return u32(((i32(D.gy) % 4) + 4) % 4); }
fn listed(which: u32, i: u32) -> u32 { return 16u + which * D.gw * D.gh + i; }
fn enlist(which: u32, at: u32) {
  let i = atomicAdd(&queue[which * 4u + 3u], 1u);
  if (i % 64u == 0u) { atomicAdd(&queue[which * 4u], 1u); }
  atomicStore(&queue[listed(which, i)], at);
}
fn inkOf(m: Mark) -> vec4f { return vec4f(unpack2x16float(m.rg), unpack2x16float(m.b)); }
/// Como lo ve el ojo: un salto en lo oscuro cuenta más
fn seenAs(c: vec3f) -> vec3f { return sqrt(max(c, vec3f(0.0))); }

@compute @workgroup_size(8, 8)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let cell = vec2u(id.x & 3u, (id.y + slip()) & 3u);
  if (cell.y == ROOK[cell.x]) { return; }
  if (id.y < cell.y || id.y - cell.y + 3u >= D.gh) { enlist(1u, at); return; }
  let x0 = id.x - cell.x;
  let y0 = id.y - cell.y;
  var kin: array<Mark, 4>;
  var even = true;
  for (var k = 0u; k < 4u; k++) {
    kin[k] = dots[(y0 + ROOK[k]) * D.gw + x0 + k];
    even = even && kin[k].id == kin[0].id;
  }
  // Y los de alrededor: algo fino puede pasar entre los cuatro
  if (even && x0 >= 4u && x0 + 8u <= D.gw && y0 >= 4u && y0 + 8u <= D.gh) {
    even = dots[(y0 + ROOK[3]) * D.gw + x0 - 1u].id == kin[0].id && dots[(y0 + ROOK[0]) * D.gw + x0 + 4u].id == kin[0].id
      && dots[(y0 - 1u) * D.gw + x0 + 1u].id == kin[0].id && dots[(y0 + 4u) * D.gw + x0 + 2u].id == kin[0].id;
  }
  if (even) {
    // Un plano por los cuatro: el color y la distancia (su inversa, que en una superficie plana va recta)
    var mid = vec4f(0.0);
    var dx = vec4f(0.0);
    var dy = vec4f(0.0);
    var v: array<vec4f, 4>;
    for (var k = 0u; k < 4u; k++) {
      v[k] = vec4f(seenAs(inkOf(kin[k]).xyz), 1.0 / kin[k].far);
      mid += 0.25 * v[k];
      dx += 0.2 * (f32(k) - 1.5) * v[k];
      dy += 0.2 * (f32(ROOK[k]) - 1.5) * v[k];
    }
    var off = 0.0;
    var bent = 0.0;
    for (var k = 0u; k < 4u; k++) {
      let d = abs(mid + dx * (f32(k) - 1.5) + dy * (f32(ROOK[k]) - 1.5) - v[k]);
      off = max(off, maxc(d.xyz));
      bent = max(bent, d.w);
    }
    if (off < 0.016 && maxc(abs(dx.xyz) + abs(dy.xyz)) < 0.03 && bent <= 0.004 * mid.w) {
      let now = mid + dx * (f32(cell.x) - 1.5) + dy * (f32(cell.y) - 1.5);
      let c = max(now.xyz, vec3f(0.0));
      dots[at] = Mark(packRG(c * c), packB(c * c, inkOf(kin[0]).w), kin[0].id, select(1.0 / now.w, kin[0].far, kin[0].id == NOBODY), kin[0].n);
      return;
    }
  }
  enlist(0u, at);
}
/// ¿Es lo mismo que ya se pintó en este píxel? Vale el color del más cercano, si los que son como él están de acuerdo
@compute @workgroup_size(8, 8)
fn glean(@builtin(workgroup_id) crew: vec3u, @builtin(local_invocation_index) one: u32) {
  let i = crew.x * 64u + one;
  if (i >= atomicLoad(&queue[3])) { return; }
  let at = atomicLoad(&queue[listed(0u, i)]);
  let id = vec2u(at % D.gw, at / D.gw);
  let cell = vec2u(id.x & 3u, (id.y + slip()) & 3u);
  let eye = sightFor(f32(id.x) + 0.5, f32(i32(D.gy) + i32(id.y)) + 0.5);
  let h = intersect(eye.ro, eye.rd, FAR);
  var me = NOBODY;
  var far = FAR;
  var n = vec3f(0.0, 0.0, 1.0);
  var ok = true;
  if (h.tri != NONE) {
    let hit = strike(h);
    far = h.t;
    FOOT = (far * S.pixelAngle + S.pixelWidth) / f32(D.fine);
    let worn = dress(hit);
    n = worn.n;
    if (dot(eye.rd, hit.g) > 0.0) { n = -n; }
    let slot = (hit.face.word >> 16u) & 0xffu;
    let marks = pen[hit.obj * 2u + 1u];
    var part = 0u;
    if (marks != 0u) {
      let t = numberAt(hit.face.tri) - data[S.objs + hit.obj * OBJ_STRIDE + 33u];
      part = (pen[marks + (t >> 2u)] >> ((t & 3u) * 8u)) & 0xffu;
    }
    me = hit.obj | (slot << 16u) | (part << 24u);
    // La pluma se lee aparte: dentro de la condición, el compilador de la tarjeta hacía un programa que la tiraba
    let o = pen[hit.obj * 2u] + slot * PEN_STRIDE;
    let glass = pf(o + Q_GLASS);
    ok = select(false, true, worn.s.opacity >= 0.5);
    if (glass > 0.0) { ok = false; }
  }
  if (ok) {
    let corner = (id.y - cell.y) * D.gw + id.x - cell.x;
    var kin: array<Mark, 4>;
    for (var k = 0u; k < 4u; k++) { kin[k] = dots[corner + ROOK[k] * D.gw + k]; }
    var best = 4u;
    var near = 99.0;
    var low = vec3f(1e9);
    var high = vec3f(-1e9);
    for (var k = 0u; k < 4u; k++) {
      let it = kin[k];
      let alike = it.id == me && abs(it.far - far) <= 0.02 * far && (me == NOBODY || dot(octDecode(it.n), n) >= 0.96);
      if (alike) {
        let c = seenAs(inkOf(it).xyz);
        low = min(low, c);
        high = max(high, c);
        let d = vec2f(f32(k) - f32(cell.x), f32(ROOK[k]) - f32(cell.y));
        if (dot(d, d) < near) { near = dot(d, d); best = k; }
      }
    }
    if (best < 4u && maxc(high - low) < 0.07) {
      let it = kin[best & 3u];
      dots[at] = Mark(it.rg, it.b, me, far, select(octEncode(n), 0u, me == NOBODY));
      return;
    }
  }
  enlist(1u, at);
}
@compute @workgroup_size(8, 8)
fn picture(@builtin(global_invocation_id) id0: vec3u, @builtin(workgroup_id) crew: vec3u, @builtin(local_invocation_index) one: u32) {
  var id = id0.xy;
  if (T.s0 == SOW) {
    let y = i32(id.y * 4u + ROOK[id.x & 3u]) - i32(slip());
    if (y < 0) { return; }
    id.y = u32(y);
  } else if (T.s0 == LAST) {
    let i = crew.x * 64u + one;
    if (i >= atomicLoad(&queue[7])) { return; }
    let to = atomicLoad(&queue[listed(1u, i)]);
    id = vec2u(to % D.gw, to / D.gw);
  }
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let gy = i32(D.gy) + i32(id.y);
  let eye = sightFor(f32(id.x) + 0.5, f32(gy) + 0.5);
  let py = u32(max(gy, 0)) / D.fine;
  PIX = hash3(id.x / D.fine, py, 77u);
  // Los cuatro primeros, seguidos: así sus rayos de sombra se reparten bien entre ellos
  SUB = (u32(max(gy, 0)) % D.fine) * D.fine + id.x % D.fine;
  if (T.s0 == SOW) { SUB = id.x & 3u; } else if (T.s0 == LAST) { SUB += 4u; }
  // El sol no es un punto: la sombra de lo que está lejos sale algo blanda
  let j = sample2D(PIX, SUB, 3u);
  let t0 = tangentOf(D.sun);
  SUN = normalize(D.sun + (t0 * (j.x - 0.5) + cross(D.sun, t0) * (j.y - 0.5)) * 0.022);
  var ro = eye.ro;
  var gone = 0.0;
  var pass0 = vec3f(1.0);
  var add = vec3f(0.0);
  for (var i = 0u; i < 16u; i++) {
    let h = intersect(ro, eye.rd, FAR);
    if (h.tri == NONE) { break; }
    let hit = strike(h);
    let far = gone + h.t;
    FOOT = (far * S.pixelAngle + S.pixelWidth) / f32(D.fine);
    let worn = dress(hit);
    let step0 = max(2e-6 * (1.0 + maxc(abs(hit.p))), 1e-5);
    if (worn.s.opacity < 0.5) {
      ro = hit.p + eye.rd * step0;
      gone += h.t;
      continue;
    }
    var g = hit.g;
    var n = worn.n;
    if (dot(eye.rd, g) > 0.0) { g = -g; n = -n; }
    let slot = (hit.face.word >> 16u) & 0xffu;
    let o = pen[hit.obj * 2u] + slot * PEN_STRIDE;
    let glass = pf(o + Q_GLASS);
    if (glass > 0.0) {
      // Un cristal: lo que refleja se suma, y se sigue mirando
      let R = reflect(eye.rd, n);
      let f = clamp(0.06 + pf(o + Q_MIRROR) + 0.9 * pow(1.0 - abs(dot(n, eye.rd)), 5.0), 0.0, 1.0);
      let top = glance(hit.p + g * D.lift, R, true);
      add += pass0 * hazed(top.c, far) * f;
      pass0 *= (1.0 - f) * mix(vec3f(1.0), worn.s.color, glass);
      ro = hit.p + eye.rd * step0;
      gone += h.t;
      continue;
    }
    let marks = pen[hit.obj * 2u + 1u];
    var part = 0u;
    if (marks != 0u) {
      let t = numberAt(hit.face.tri) - data[S.objs + hit.obj * OBJ_STRIDE + 33u];
      part = (pen[marks + (t >> 2u)] >> ((t & 3u) * 8u)) & 0xffu;
    }
    var c: vec3f;
    if ((pen[o + 20u] & WATER) != 0u) { c = waterAt(hit.p, eye.rd, o, worn.s.color, g, FOOT * f32(D.fine) / max(0.08, abs(dot(g, eye.rd)))); }
    else {
      c = toneOf(hit, worn, n, g, eye.rd, o, true);
      let mirror = pf(o + Q_MIRROR);
      if (mirror > 0.0) {
        let f = clamp(mirror + (1.0 - mirror) * pow(1.0 - abs(dot(n, eye.rd)), 5.0) * min(1.0, mirror * 3.0), 0.0, 1.0);
        c = mix(c, glance(hit.p + g * D.lift, reflect(eye.rd, n), true).c * mix(vec3f(1.0), worn.s.color, 0.4), f);
      }
    }
    c = (hazed(c, far) * D.tint) * pass0 + add;
    dots[at] = Mark(packRG(c), packB(c, 0.0), hit.obj | (slot << 16u) | (part << 24u), far, octEncode(n));
    return;
  }
  // El cielo: no es de nadie, pero cubre (la cuarta media, negativa)
  let s = skyAt(eye.rd) * pass0 + add;
  dots[at] = Mark(packRG(s), packB(s, -1.0), NOBODY, FAR, 0u);
}
