// El evaluador de texturas de la GPU: un intérprete de las recetas que escribe src/gpu/encode.ts a partir de la forma
// intermedia (src/tex/ir.ts). El sombreador se compila una sola vez y sirve para cualquier escena.
// Es el gemelo de src/tex/eval.ts, noise.ts y edgefield.ts: test/gpu.test.ts comprueba que dan los mismos números.

// ------------------------------------------------------------------ ruido (igual que src/tex/noise.ts)

fn perm(i: u32) -> u32 { return data[S.perm + i]; }
fn grad3(h0: u32, x: f32, y: f32, z: f32) -> f32 {
  let h = h0 & 15u;
  let u = select(y, x, h < 8u);
  let v = select(select(z, x, h == 12u || h == 14u), y, h < 4u);
  return select(-u, u, (h & 1u) == 0u) + select(-v, v, (h & 2u) == 0u);
}
fn noise3(p: vec3f, seed: u32) -> f32 {
  let fl = floor(p);
  let c = vec3i(fl);
  let X = (bitcast<u32>(c.x) + seed) & 255u;
  let Y = (bitcast<u32>(c.y) + (seed >> 8u)) & 255u;
  let Z = (bitcast<u32>(c.z) + (seed >> 16u)) & 255u;
  let f = p - fl;
  let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let A = perm(X) + Y;
  let B = perm(X + 1u) + Y;
  let AA = perm(A) + Z;
  let AB = perm(A + 1u) + Z;
  let BA = perm(B) + Z;
  let BB = perm(B + 1u) + Z;
  let g = f - vec3f(1.0);
  let x00 = mix(grad3(perm(AA), f.x, f.y, f.z), grad3(perm(BA), g.x, f.y, f.z), w.x);
  let x10 = mix(grad3(perm(AB), f.x, g.y, f.z), grad3(perm(BB), g.x, g.y, f.z), w.x);
  let x01 = mix(grad3(perm(AA + 1u), f.x, f.y, g.z), grad3(perm(BA + 1u), g.x, f.y, g.z), w.x);
  let x11 = mix(grad3(perm(AB + 1u), f.x, g.y, g.z), grad3(perm(BB + 1u), g.x, g.y, g.z), w.x);
  return mix(mix(x00, x10, w.y), mix(x01, x11, w.y), w.z);
}
/// Lo que vale de media una cresta, y una octava más fina que lo que se ve (`fine`, en vueltas del dibujo) no se calcula
const CREST = 0.629;
fn fbm(p0: vec3f, octaves: u32, gain: f32, lac: f32, seed: u32, fine: f32) -> f32 {
  var p = p0;
  var k = fine;
  var sum = 0.0;
  var amp = 1.0;
  var norm = 0.0;
  for (var o = 0u; o < octaves; o++) {
    let w = select(clamp(1.5 - k, 0.0, 1.0), 1.0, o == 0u);
    if (w > 0.0) { sum += w * amp * noise3(p, seed + o * 131u); }
    k *= lac;
    norm += amp;
    amp *= gain;
    p *= lac;
  }
  return clamp(0.5 + 0.5 * sum / norm, 0.0, 1.0);
}
/// Crestas: 1 donde el ruido cruza el cero, 0 lejos
fn ridged(p0: vec3f, octaves: u32, gain: f32, lac: f32, seed: u32, fine: f32) -> f32 {
  var p = p0;
  var k = fine;
  var sum = 0.0;
  var amp = 1.0;
  var norm = 0.0;
  for (var o = 0u; o < octaves; o++) {
    let w = select(clamp(1.5 - k, 0.0, 1.0), 1.0, o == 0u);
    var r = CREST;
    if (w > 0.0) {
      let c = 1.0 - abs(noise3(p, seed + o * 131u));
      r = mix(CREST, c * c, w);
    }
    sum += amp * r;
    k *= lac;
    norm += amp;
    amp *= gain;
    p *= lac;
  }
  return sum / norm;
}
/// Giro fijo del dominio (ver SPIN en src/tex/ir.ts), por columnas
const SPIN = mat3x3f(0.747253057, 0.662758183, -0.04862571, -0.515452185, 0.624238621, 0.587056376, 0.419430463, -0.413615443, 0.808084372);
fn warpedFbm(at0: vec3f, oct: u32, gain: f32, lac: f32, warp: f32, seed: u32, kind: u32, fine: f32) -> f32 {
  let p0 = SPIN * at0;
  var p = p0;
  if (warp > 0.0) {
    let w = vec3f(noise3(p0 + vec3f(5.2, 1.3, 7.1), seed + 17u), noise3(p0 + vec3f(9.4, 3.7, 2.8), seed + 29u), noise3(p0 + vec3f(1.9, 8.6, 4.4), seed + 43u));
    p += warp * w;
  }
  if (kind != 0u) {
    let r = ridged(p, oct, gain, lac, seed, fine);
    return select(1.0 - r, r, kind == 1u);
  }
  return fbm(p, oct, gain, lac, seed, fine);
}
/// Celdas: x = distancia al punto más cercano, y = al segundo, z = azar propio de la celda
fn cells(p: vec3f, jitter: f32, seed: u32) -> vec3f {
  let c = vec3i(floor(p));
  let f = p - floor(p);
  var f1 = 1e30;
  var f2 = 1e30;
  var id = 0u;
  for (var k = -1; k <= 1; k++) {
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let o = vec3i(i, j, k);
        let g = bitcast<vec3u>(c + o);
        let h = hash3(g.x + seed, g.y, g.z);
        let r = vec3f(f32(h & 1023u), f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) / 1023.0 - 0.5;
        let q = vec3f(o) + 0.5 + jitter * r - f;
        let d = dot(q, q);
        if (d < f1) {
          f2 = f1;
          f1 = d;
          id = h;
        } else if (d < f2) { f2 = d; }
      }
    }
  }
  return vec3f(sqrt(f1), sqrt(f2), unit(hash3(id, 0x51edu, seed)));
}

/// Un punto de los sueltos, visto desde p: hacia dónde queda en el plano de la superficie, su radio y su turno
struct Dot { at: vec3f, r: f32, turn: f32 }
fn dotIn(o: vec3i, p: vec3f, n: vec3f, a: u32) -> Dot {
  let seed = data[a + 5u];
  let g = bitcast<vec3u>(vec3i(floor(p)) + o);
  let h = hash3(g.x + seed, g.y, g.z);
  let r = vec3f(f32(h & 1023u), f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) / 1023.0 - 0.5;
  let q = vec3f(o) + 0.5 + F(a + 1u) * r - fract(p);
  let up = dot(q, n);
  let turn = unit(hash3(h, 0x51edu, seed));
  return Dot(q - up * n, F(a + 2u) * (1.0 - F(a + 3u) * turn) * min(1.0, (0.6 - abs(up)) * 10.0), turn);
}
/// Puntos redondos sueltos (roundDots en src/tex/noise.ts, que lo cuenta). Parámetros: 0 celdas por metro · 1 desorden · 2 radio · 3 variación · 4 borde · 5 semilla
fn roundDots(p: vec3f, n: vec3f, a: u32) -> f32 {
  var most = 0.0;
  for (var i = 0; i < 27; i++) {
    let c = dotIn(vec3i(i % 3, (i / 3) % 3, i / 9) - 1, p, n, a);
    let d = length(c.at);
    var r = c.r;
    // Casi nunca se pasa de aquí: solo dentro de un punto se mira si otro lo aprieta
    for (var j = 0; j < 27 && d < r; j++) {
      let e = dotIn(vec3i(j % 3, (j / 3) % 3, j / 9) - 1, p, n, a);
      if (e.r > 0.0 && e.turn < c.turn) { r = min(r, distance(e.at, c.at) - e.r); }
    }
    if (d < r) { most = max(most, 1.0 - smoothT(r * (1.0 - F(a + 4u)), r, d)); }
  }
  return most;
}

fn equalize(t: u32, v: f32) -> f32 {
  let x = (v - F(t)) * F(t + 1u);
  if (!(x > 0.0)) { return 0.0; }
  if (x >= 512.0) { return 1.0; }
  let i = u32(x);
  return mix(F(t + 2u + i), F(t + 3u + i), x - f32(i));
}
fn smoothT(lo: f32, hi: f32, v: f32) -> f32 {
  if (hi == lo) { return select(1.0, 0.0, v < lo); }
  let t = clamp((v - lo) / (hi - lo), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// ------------------------------------------------------------------ cantos y huecos (igual que src/tex/edgefield.ts)

// Registro: 0 celda · 1..3 origen · 4 máscara de la tabla · 5 claves · 6 inicios · 7 lista · 8 aristas
fn edgeSum(e: u32, p: vec3f, width: f32) -> vec2f {
  let c = vec3i(floor((p - F3(e + 1u)) / F(e)));
  if (any(c < vec3i(0)) || any(c > vec3i(1023))) { return vec2f(0.0); }
  let key = u32(c.x) | (u32(c.y) << 10u) | (u32(c.z) << 20u);
  let tmask = data[e + 4u];
  let keys = data[e + 5u];
  var s = (key * 0x9e3779b1u) & tmask;
  loop {
    let k = data[keys + s];
    if (k == key) { break; }
    if (k == NONE) { return vec2f(0.0); }
    s = (s + 1u) & tmask;
  }
  let first = data[data[e + 6u] + s];
  let last = data[data[e + 6u] + s + 1u];
  let list = data[e + 7u];
  let segs = data[e + 8u];
  var sum = vec2f(0.0);
  for (var i = first; i < last; i++) {
    let o = segs + data[list + i] * 8u;
    let he = F(o + 7u);
    let we = max(he, width);
    let a = F3(o);
    let u = F3(o + 3u) - a;
    let len = length(u);
    let q = p - a;
    let t0 = dot(q, u) / len;
    // Distancia a la recta por el residuo, no por la resta de cuadrados: en float32 esa resta pierde el milímetro
    let perp = q - u * (t0 / len);
    let a2 = dot(perp, perp);
    let w2 = we * we;
    if (a2 >= w2) { continue; }
    let ch = sqrt(w2 - a2) / we;
    let s0 = max(-t0 / we, -ch);
    let s1 = min((len - t0) / we, ch);
    if (s1 <= s0) { continue; }
    // La misma integral que en edgefield.ts, en unidades de la anchura
    let A = 1.0 - a2 / w2;
    let k3 = 2.0 * A / 3.0;
    let i1 = s1 * (A * A + s1 * s1 * (s1 * s1 / 5.0 - k3));
    let i0 = s0 * (A * A + s0 * s0 * (s0 * s0 / 5.0 - k3));
    let theta = F(o + 6u);
    let v = (i1 - i0) * (15.0 / 16.0) * select(1.0, width / we, he > 0.0);
    if (theta > 0.0) { sum.x += theta * v; } else { sum.y -= theta * v; }
  }
  return sum;
}
fn edgeMask(s: f32) -> f32 {
  let t = clamp((s / (PI / 3.0) - 0.2) / 0.8, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// ------------------------------------------------------------------ piezas (igual que pieceAt, tileAt y weaveAt en src/tex/ir.ts)

/// Punto que se evalúa, en el espacio del objeto: lo leen los campos que salen de la geometría
var<private> G0: vec3f;
/// Marco de la pieza en curso: ejes del dibujo, desplazamiento, tono, inclinación, tronco torcido y arranque de la veta
var<private> frAxis: vec3u;
var<private> frMove: vec3f;
var<private> frTone: f32;
var<private> frTilt: vec2f;
var<private> frLean: vec2f;
var<private> frStart: f32;
/// El color de la paleta que le toca, si la hay
var<private> frDye: u32;
/// Registro de piezas de la ranura en curso (0 = sin cortar)
var<private> PIECE: u32;
/// Lo que pesa cada esquina del triángulo en el punto en curso, en el orden de la malla: con eso se leen las marcas, que van en los vértices
var<private> BARY: vec3f;
/// Ancho de un píxel sobre la superficie, en metros, y cuántos rasgos de la última hoja caben en él (de 0.5 a 1.5 el
/// dibujo se funde en su media: OP_FADE; por encima ya no se calcula)
var<private> FOOT: f32;
var<private> FK: f32;
/// Lo ancha que se ve una raya: nunca menos que el píxel (igual que lineWidth en src/tex/eval.ts)
fn lineWidth(w: f32, most: f32) -> f32 { return min(max(FOOT, w), max(w, most)); }

// Registro: 0 ¿losas? · 1 largo · 2 ancho · 3 desfase · 4 eje del largo en el suelo · 5 ¿de pie en las paredes? · 6 junta ·
// 7 variación de tono · 8 inclinación · 9 semilla · 10 parte de cada triángulo (0 = una sola) · 11 partes: eje y centro (4)
// · 12 ¿el reflejo alargado sigue a la pieza? · 13 colores de la paleta (0 = sin ella) · 14 dónde está · 15 antes de qué capa se tiñe
struct TileHit { r: u32, c: u32, w: u32, col: i32, row: i32, edge: f32 }
fn tileAt(p: vec3f, n: vec3f) -> TileHit {
  let a = abs(n);
  var t: TileHit;
  t.w = select(select(1u, 0u, a.x >= a.y), 2u, a.z >= a.x && a.z >= a.y);
  if (t.w == 2u) {
    t.r = data[PIECE + 4u];
    t.c = 1u - t.r;
  } else {
    let up = data[PIECE + 5u] != 0u;
    t.r = select(1u - t.w, 2u, up);
    t.c = select(2u, 1u - t.w, up);
  }
  let L = F(PIECE + 1u);
  let W = F(PIECE + 2u);
  let v = p[t.c] / W;
  let row = floor(v);
  let u = p[t.r] / L + F(PIECE + 3u) * row;
  let col = floor(u);
  let fu = (u - col) * L;
  let fv = (v - row) * W;
  t.row = i32(row);
  t.col = i32(col);
  t.edge = min(min(fu, L - fu), min(fv, W - fv));
  return t;
}
fn pieceAt(p: vec3f, n: vec3f, tri: u32) {
  var id: u32;
  if (data[PIECE] != 0u) {
    let t = tileAt(p, n);
    id = hash3(bitcast<u32>(t.col), bitcast<u32>(t.row), data[PIECE + 9u] + t.w * 7919u);
    frAxis = vec3u(t.c, t.w, t.r);
    frMove = vec3f(-(f32(t.row) + 0.5) * F(PIECE + 2u), -p[t.w], -(f32(t.col) + 0.5 - F(PIECE + 3u) * f32(t.row)) * F(PIECE + 1u));
  } else {
    let of0 = data[PIECE + 10u];
    var part = 0u;
    if (of0 != 0u) { part = data[of0 + tri]; }
    let e = data[PIECE + 11u] + part * 4u;
    let k = data[e];
    id = hash3(part, data[PIECE + 9u], 0x9d2cu);
    frAxis = vec3u((k + 1u) % 3u, (k + 2u) % 3u, k);
    let centre = F3(e + 1u);
    frMove = -vec3f(centre[frAxis.x], centre[frAxis.y], centre[frAxis.z]);
  }
  let a = f32(id & 1023u) / 1023.0;
  let b = f32((id >> 10u) & 1023u) / 1023.0;
  frMove += vec3f(select(-1.0, 1.0, (id & 1u) != 0u) * (0.05 + 0.2 * a), select(-1.0, 1.0, (id & 1024u) != 0u) * (0.03 + 0.12 * b), 0.0);
  frStart = f32((id >> 20u) & 1023u) * 0.05;
  let g = hash3(id, 0x71u, 3u);
  frLean = 0.07 * (vec2f(f32(g & 1023u), f32((g >> 10u) & 1023u)) / 1023.0 * 2.0 - 1.0);
  let h = hash3(id, 0x35u, 7u);
  frTone = 1.0 + F(PIECE + 7u) * (f32(h & 1023u) / 1023.0 * 2.0 - 1.0);
  let dyes = data[PIECE + 13u];
  if (dyes != 0u) { frDye = data[PIECE + 14u] + (hash3(id, 0x51u, 11u) % dyes) * 3u; }
  frTilt = F(PIECE + 8u) * (vec2f(f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) / 1023.0 * 2.0 - 1.0);
}
/// Pone el punto y busca su pieza
fn enter(slot: u32, p: vec3f, n: vec3f, tri: u32) {
  PIECE = data[slot + SLOT_PIECES];
  G0 = p;
  if (PIECE != 0u) { pieceAt(p, n, tri); }
}
/// Del punto del objeto (G0) al del dibujo
fn place() -> vec3f {
  if (PIECE == 0u) { return G0; }
  let q = vec3f(G0[frAxis.x], G0[frAxis.y], G0[frAxis.z]) + frMove;
  return vec3f(q.xy + frLean * q.z, q.z + frStart);
}
fn weaveAt(p: vec2f, mode: u32) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p) - 0.5;
  if (mode == 3u) {
    let d = abs(abs(f.x) - 0.13 - 0.2 * (f.y + 0.5)) / 0.19;
    if (d >= 1.0) { return 0.0; }
    return sqrt(1.0 - d * d) * (0.75 + 0.25 * cos(2.0 * PI * f.y));
  }
  var over = ((i.x + i.y) & 1) == 0;
  if (mode == 1u) { over = ((i.x - i.y) & 3) < 2; }
  if (mode == 2u) { over = (((i.x >> 1u) + (i.y >> 1u)) & 1) == 0; }
  let q = select(f.yx, f, over);
  let dip = select(0.2, 0.4, mode == 0u);
  return sqrt(1.0 - q.x * q.x * 3.4) * (1.0 - dip + dip * cos(2.0 * PI * q.y));
}

// ------------------------------------------------------------------ intérprete de máscaras

const OP_CONST = 0u;
const OP_NOISE = 1u;
const OP_CELLS_RANDOM = 2u;
const OP_CELLS_BORDER = 3u;
const OP_CELLS_FILL = 4u;
const OP_STRIPES = 5u;
const OP_RINGS = 6u;
const OP_CHECKER = 7u;
const OP_DOTS = 8u;
const OP_BRICKS = 9u;
const OP_GRADIENT = 10u;
const OP_EDGES = 11u;
const OP_FACING = 12u;
const OP_FACES = 13u;
const OP_BRICKS_RANDOM = 14u;
const OP_WEAVE = 15u;
const OP_JOINT = 16u;
const OP_IMAGE = 17u;
const OP_SPOT = 18u;
const OP_EDGES_AT = 19u; // la de los cantos, ya sumada
const OP_CELLS_DOTS = 20u;
const OP_MARK = 21u;
const OP_PLACE = 22u; // una coordenada, para una cuenta
const OP_TAKE = 23u;
const OP_AND = 32u; // de aquí en adelante trabajan sobre la pila
const OP_OR = 33u;
const OP_NOT = 34u;
const OP_BREAKUP = 35u;
const OP_SMOOTH = 36u;
const OP_POWER = 37u;
const OP_FADE = 38u;
const OP_GATE = 39u; // si lo de arriba de la pila ya es 0, se salta lo que falta de su producto
const OP_DEED = 40u; // una instrucción de una cuenta
const OP_KEEP = 41u;
const OP_UNIT = 42u;
const OP_STASH = 43u;

// Pila de resultados a medias. Con 8 huecos caben recetas de 8 niveles; encode.ts rechaza las más hondas.
var<private> stk: array<f32, 8>;
/// Lo que una cuenta calcula una vez y usa varias
var<private> kept: array<f32, 16>;

/// Una hoja del árbol: el campo de la instrucción en `a` (parámetros a partir de a)
fn leaf(op: u32, a: u32, p: vec3f, n: vec3f, tri: u32, lod: u32) -> f32 {
  switch (op) {
    case OP_NOISE: {
      let fr = F3(a);
      FK = FOOT * F(a + 16u);
      if (FK >= 1.5) { return 0.5; }
      let q = p * fr - F3(a + 12u) * (F(a + 15u) * dot(F3(a + 12u), p));
      if (lod != 0u) { return equalize(data[a + 9u], warpedFbm(q, data[a + 8u], F(a + 4u), F(a + 5u), F(a + 6u), data[a + 7u], data[a + 11u], FK)); }
      return equalize(data[a + 10u], warpedFbm(q, data[a + 3u], F(a + 4u), F(a + 5u), F(a + 6u), data[a + 7u], data[a + 11u], FK));
    }
    case OP_CELLS_RANDOM, OP_CELLS_BORDER, OP_CELLS_FILL: {
      FK = FOOT * F(a);
      if (FK >= 1.5 && op != OP_CELLS_BORDER) { return 0.5; }
      let c = cells(p * F(a), F(a + 1u), data[a + 2u]);
      if (op == OP_CELLS_RANDOM) { return c.z; }
      if (op == OP_CELLS_BORDER) { return 1.0 - smoothT(0.5 * F(a + 3u), 1.5 * F(a + 3u), c.y - c.x); }
      return equalize(data[a + 3u], c.y - c.x);
    }
    case OP_CELLS_DOTS: { return roundDots(p * F(a), n, a); }
    case OP_STRIPES: {
      let c = dot(p, F3(a));
      let duty = F(a + 3u);
      let soft = F(a + 4u);
      var x = c - floor(c) - duty * 0.5;
      x -= floor(x + 0.5);
      return 1.0 - smoothT(duty * 0.5 - soft * 0.5, duty * 0.5 + soft * 0.5, abs(x));
    }
    case OP_RINGS: {
      let k = data[a];
      let q = select(select(p.xy, p.zx, k == 1u), p.yz, k == 0u) - vec2f(F(a + 1u), F(a + 2u));
      let d = length(q);
      // Lo juntos que se ven los anillos depende de cómo los corta la cara: de plano, se abren
      let m = select(n, vec3f(n[frAxis.x], n[frAxis.y], n[frAxis.z]), PIECE != 0u);
      let e = dot(q, select(select(m.xy, m.zx, k == 1u), m.yz, k == 0u)) / (d + 1e-9);
      FK = FOOT * F(a + 3u) * sqrt(1.0 - min(1.0, e * e));
      if (FK >= 1.5) { return 0.5; }
      var r = d * F(a + 3u);
      let wob = F(a + 5u);
      if (wob > 0.0) {
        var w = vec3f(F(a + 4u));
        w[k] = F(a + 7u);
        r += wob * 2.2 * noise3(p * w, data[a + 6u] + 5u);
      }
      if (data[a + 8u] == 0u) { return 1.0 - abs(2.0 * fract(r) - 1.0); }
      // Madera: lo ancho y lo oscuro que es cada anillo cambia de un año a otro
      let seed = data[a + 6u];
      r += 0.6 * noise3(vec3f(r * 0.31, 7.7, 3.3), seed + 9u);
      let year = floor(r);
      let v = r - year;
      return v * v * (1.0 - smoothT(0.9, 1.0, v)) * (0.45 + 0.55 * unit(hash3(bitcast<u32>(i32(year)), seed, 77u)));
    }
    case OP_CHECKER: {
      let c = vec3i(floor(p * F(a)));
      return f32((c.x + c.y + c.z) & 1);
    }
    case OP_DOTS: {
      let q = fract(p * F(a)) - 0.5;
      let r = F(a + 1u);
      return 1.0 - smoothT(r * 0.9, r * 1.1, length(q));
    }
    case OP_BRICKS: {
      let size = F3(a);
      let w = p.z / size.z;
      let row = floor(w);
      let shift = select(0.0, F(a + 3u), (i32(row) & 1) != 0);
      let f = fract(vec3f(p.x / size.x + shift, p.y / size.y + shift, w));
      let d = min(f, 1.0 - f) * size;
      let mw = F(a + 4u);
      if (mw <= 0.0) { return 1.0; }
      var most = 0.0;
      for (var k = 0u; k < 3u; k++) {
        let seen = select(lineWidth(2.0 * mw, size[k]) / 2.0, mw, n[k] * n[k] > 0.5);
        most = max(most, (mw / seen) * (1.0 - smoothT(seen * 0.8, seen * 1.2, d[k])));
      }
      return 1.0 - most;
    }
    case OP_BRICKS_RANDOM: {
      FK = FOOT / min(F(a), min(F(a + 1u), F(a + 2u)));
      let row = floor(p.z / F(a + 2u));
      let shift = select(0.0, F(a + 3u), (i32(row) & 1) != 0);
      return unit(hash3(bitcast<u32>(i32(floor(p.x / F(a) + shift))), bitcast<u32>(i32(floor(p.y / F(a + 1u) + shift))), bitcast<u32>(i32(row) * 31) + data[a + 4u]));
    }
    case OP_WEAVE: {
      let m = abs(n);
      let top = m.z >= m.x && m.z >= m.y;
      let side = !top && m.x >= m.y;
      let q = vec2f(select(G0.x, G0.y, side), select(G0.z, G0.y, top)) * F(a);
      if (data[a + 1u] == 4u) {
        FK = FOOT * F(a);
        if (FK >= 1.5) { return 0.5; }
        let w = select(select(20.5, 10.5, side), 0.5, top);
        return equalize(data[a + 2u], noise3(vec3f(q.x, q.y * 0.02, w), 91u) + noise3(vec3f(q.x * 0.02, q.y, w), 92u));
      }
      FK = FOOT * F(a) * 1.5;
      return weaveAt(q, data[a + 1u]);
    }
    case OP_JOINT: {
      let gap = F(PIECE + 6u);
      let seen = lineWidth(gap, min(F(PIECE + 1u), F(PIECE + 2u)));
      return (gap / seen) * (1.0 - smoothT(seen * 0.3, seen * 0.6, tileAt(G0, n).edge));
    }
    case OP_GRADIENT: { return clamp((G0[data[a]] - F(a + 1u)) * F(a + 2u), 0.0, 1.0); }
    case OP_SPOT: {
      let k = data[a + 1u];
      let q = select(G0, abs(G0), vec3<bool>(k == 0u, k == 1u, k == 2u));
      let count = data[a];
      var best = 1e30;
      for (var i = 0u; i < max(1u, count - 1u); i++) {
        let s = F3(a + 4u + 3u * i);
        let u = select(F3(a + 4u + 3u * min(i + 1u, count - 1u)) - s, vec3f(0.0), count == 1u);
        let w = q - s;
        let l = dot(u, u);
        let d = w - u * select(0.0, clamp(dot(w, u) / l, 0.0, 1.0), l > 0.0);
        best = min(best, dot(d, d));
      }
      return 1.0 - smoothT(F(a + 2u), F(a + 3u), sqrt(best));
    }
    case OP_EDGES: {
      if (lod != 0u) { return 0.0; }
      let s = edgeSum(data[a], (G0 - F3(a + 4u)) * F(a + 3u), F(a + 1u));
      return edgeMask(select(s.y, s.x, data[a + 2u] == 0u));
    }
    case OP_EDGES_AT: {
      if (lod != 0u) { return 0.0; }
      let s = edgesHere(data[a], data[a + 1u]);
      return edgeMask(select(s.y, s.x, data[a + 2u] == 0u));
    }
    case OP_FACING: { return smoothT(F(a + 3u), F(a + 4u), dot(n, F3(a))); }
    case OP_FACES: { return f32((data[data[a] + (tri >> 5u)] >> (tri & 31u)) & 1u); }
    case OP_MARK: {
      let e = data[data[a] + tri];
      return dot(vec3f(f32(e & 1023u), f32((e >> 10u) & 1023u), f32((e >> 20u) & 1023u)), BARY) / 1023.0;
    }
    case OP_PLACE: { let k = data[a]; return select(n[min(k, 5u) - min(k, 3u)], p[min(k, 2u)], k < 3u); }
    case OP_TAKE: { return kept[data[a] & 15u]; }
    case OP_IMAGE: {
      let ch = data[a + 1u];
      let cover = photoHere(data[a], p, n, tri, select(WANT_COLOR, WANT_DATA, ch >= 2u && ch <= 4u));
      let v = photoChannel(ch);
      if (data[a + 2u] == 0u) { return cover * v; }
      return cover * equalize(data[a + 2u], v);
    }
    default: { return F(a); }
  }
}

/// Una foto en el punto en curso (deja sus valores en PHO). La que cubre el objeto va en el marco del dibujo, así que cada
/// tabla sale de otro trozo; la pegada en un sitio y la que sigue UV, en el del objeto
fn photoHere(ph: u32, q: vec3f, n: vec3f, tri: u32, want: u32) -> f32 {
  if (!PHOTOS) { return 0.0; }
  let own = data[ph + 6u] > 3u;
  return samplePhoto(ph, select(q, G0, own), select(n, vec3f(n[frAxis.x], n[frAxis.y], n[frAxis.z]), PIECE != 0u && !own), tri, want);
}

/// Lo que da una instrucción de una cuenta: las mismas, en el mismo orden y con los mismos arreglos que `done` en src/tex/reckon.ts
fn deed(d: u32, a: f32, b: f32, c: f32) -> f32 {
  switch (d) {
    case 0u: { return -a; }
    case 1u: { return select(0.0, 1.0, a == 0.0); }
    case 2u: { return abs(a); }
    case 3u: { return sin(a); }
    case 4u: { return cos(a); }
    case 5u: { return clamp(tan(a), -1e6, 1e6); }
    case 6u: { return asin(clamp(a, -1.0, 1.0)); }
    case 7u: { return acos(clamp(a, -1.0, 1.0)); }
    case 8u: { return atan(a); }
    case 9u: { return sqrt(max(a, 0.0)); }
    case 10u: { return exp(min(a, 60.0)); }
    case 11u: { return log(max(a, 1e-20)); }
    case 12u: { return floor(a); }
    case 13u: { return ceil(a); }
    case 14u: { return floor(a + 0.5); }
    case 15u: { return a - floor(a); }
    case 16u: { return sign(a); }
    case 17u: { return a + b; }
    case 18u: { return a - b; }
    case 19u: { return a * b; }
    case 20u: { return select(a / b, 0.0, b == 0.0); }
    case 21u: { return select(a - b * floor(a / b), 0.0, b == 0.0); }
    case 22u: {
      if (a < 0.0) { return select(0.0, select(1.0, -1.0, (i32(b) & 1) != 0) * min(pow(-a, b), 1e30), b == round(b)); }
      return select(min(pow(a, b), 1e30), 1.0, a == 0.0 && b <= 0.0);
    }
    case 23u: { return min(a, b); }
    case 24u: { return max(a, b); }
    case 25u: { return select(atan2(a, b), 0.0, a == 0.0 && b == 0.0); }
    case 26u: { return select(0.0, 1.0, a < b); }
    case 27u: { return select(0.0, 1.0, a <= b); }
    case 28u: { return select(0.0, 1.0, a == b); }
    case 29u: { return select(1.0, 0.0, b < a); }
    case 30u: { return max(b, min(c, a)); }
    case 31u: { return a + (b - a) * c; }
    case 32u: {
      if (a == b) { return select(1.0, 0.0, c < a); }
      let t = clamp((c - a) / (b - a), 0.0, 1.0);
      return t * t * (3.0 - 2.0 * t);
    }
    case 33u: { return select(c, b, a != 0.0); }
    case 34u: { return noise3(vec3f(a, b, c), 1u); }
    default: { return f32(hashIJK(vec3i(floor(vec3f(a, b, c)))) >> 8u) / 16777216.0; }
  }
}
/// El de hashU32 (src/tex/noise.ts)
fn hashIJK(q: vec3i) -> u32 {
  let u = bitcast<vec3u>(q);
  var h = (u.x * 0x9e3779b1u) ^ (u.y * 0x85ebca6bu) ^ (u.z * 0xc2b2ae35u);
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  return h ^ (h >> 16u);
}

fn evalMask(start: u32, end: u32, p: vec3f, n: vec3f, tri: u32, lod: u32) -> f32 {
  var sp = 0u;
  var pc = start;
  while (pc < end) {
    let head = data[pc];
    let op = head & 0xffu;
    let a = pc + 1u;
    pc += head >> 8u;
    if (op < OP_AND) {
      stk[sp & 7u] = leaf(op, a, p, n, tri, lod);
      sp++;
      continue;
    }
    switch (op) {
      case OP_AND, OP_OR: {
        let k = data[a];
        var v = 1.0;
        for (var i = 0u; i < k; i++) {
          sp--;
          let x = stk[sp & 7u];
          v *= select(1.0 - x, x, op == OP_AND);
        }
        stk[sp & 7u] = select(1.0 - v, v, op == OP_AND);
        sp++;
      }
      case OP_NOT: { stk[(sp - 1u) & 7u] = 1.0 - stk[(sp - 1u) & 7u]; }
      case OP_BREAKUP: {
        let v = stk[(sp - 1u) & 7u];
        if (lod == 0u && v > 0.0) {
          let r = equalize(data[a + 2u], warpedFbm(p * F(a), 3u, 0.5, 2.0, 0.0, 911u, 0u, FOOT * F(a)));
          stk[(sp - 1u) & 7u] = smoothT(-0.05, 0.05, v - 0.5 - F(a + 1u) * (r - 0.5));
        }
      }
      case OP_GATE: { if (stk[(sp - 1u) & 7u] <= 0.0) { pc += data[a]; } }
      case OP_FADE: { stk[(sp - 1u) & 7u] = mix(stk[(sp - 1u) & 7u], F(a), clamp(FK - 0.5, 0.0, 1.0)); }
      case OP_SMOOTH: { stk[(sp - 1u) & 7u] = smoothT(F(a), F(a + 1u), stk[(sp - 1u) & 7u]); }
      case OP_DEED: {
        let d = data[a];
        sp -= select(select(3u, 2u, d < 30u), 1u, d < 17u);
        stk[sp & 7u] = deed(d, stk[sp & 7u], stk[(sp + 1u) & 7u], stk[(sp + 2u) & 7u]);
        sp++;
      }
      case OP_KEEP: { kept[data[a] & 15u] = stk[(sp - 1u) & 7u]; }
      case OP_STASH: { sp--; kept[data[a] & 15u] = stk[sp & 7u]; }
      case OP_UNIT: { stk[(sp - 1u) & 7u] = clamp(stk[(sp - 1u) & 7u], 0.0, 1.0); }
      default: { stk[(sp - 1u) & 7u] = pow(max(stk[(sp - 1u) & 7u], 0.0), F(a)); }
    }
  }
  return stk[0];
}

// ------------------------------------------------------------------ superficie

struct Surf {
  color: vec3f, metallic: f32,
  emit: vec3f, rough: f32,
  opacity: f32, trans: f32, ior: f32, height: f32,
  // Lo que sigue solo vale si `ext` (algo no es lo de siempre). x = las que cambian las capas, en el orden X_*
  ext: bool,
  x: array<f32, 7>,
  sheen: vec3f, sheenRough: f32,
  radius: vec3f, difRough: f32,
  sigma: vec3f, aniso: f32,
  grain: f32,
  // Índice de la lámina fina y cuánto separa los colores el vidrio
  filmIor: f32, split: f32,
}
const X_SPECULAR = 0u;
const X_COAT = 1u;
const X_COATROUGH = 2u;
const X_SHEEN = 3u;
const X_TRANSLUCENCY = 4u;
const X_SUBSURFACE = 5u;
/// Grosor de la lámina fina, en micras
const X_FILM = 6u;

// Ranura (SLOT_STRIDE palabras): 0 valores base (SURF_SIZE, en el orden de SURF en src/tex/types.ts) · 36 valores medios
// (otros tantos) · 72 nº de capas · 73 capas · 74 relieve: 1 de capas, 2 de fotos, 4 losas inclinadas, 8 y algo lo llena · 75 hueco que deja la opacidad · 76 tinte de lo que cruza (3)
// · 79 piezas (0 = sin cortar) · 80 la foto que decide ella sola la opacidad (0 = ninguna) · 81 cuánto
const SLOT_STRIDE = 82u;
const SLOT_MEAN = 36u;
const SLOT_COUNT = 72u;
const SLOT_LAYERS = 73u;
const SLOT_RELIEF = 74u;
const SLOT_HOLE = 75u;
const SLOT_PIECES = 79u;
const SLOT_CUT = 80u;
// Capa: 0 banderas · 1 cantidad · 2 color (3) · 5 metal · 6 rugosidad · 7 opacidad · 8 emisión (3) · 11 altura · 12 y 13
// máscara · 14 las seis de X_* · 20 rampa: dónde empieza · 21 cuántos colores · 22 foto (0 = ninguna; ver photo.wgsl)
// · 23 vidrio · 24 grosor de la lámina fina · 25 cuánto llena el relieve de debajo
// · 26 rampa de la luz: dónde empieza · 27 cuántos colores
const LAYER_STRIDE = 28u;
const L_COLOR = 4u;
const L_METAL = 8u;
const L_ROUGH = 16u;
const L_OPACITY = 32u;
const L_EMIT = 64u;
const L_EXTRA = 128u; // y los cinco bits siguientes, una por propiedad
const L_EXTRAS = 0x1f80u;
const L_RAMP = 0x2000u;
const L_TRANS = 0x4000u;
const L_FILM = 0x8000u;
const L_EMBERS = 0x10000u;

fn readSurf(o: u32) -> Surf {
  var s: Surf;
  s.color = F3(o);
  s.metallic = F(o + 3u);
  s.rough = F(o + 4u);
  s.emit = F3(o + 5u);
  s.opacity = F(o + 8u);
  s.trans = F(o + 9u);
  s.ior = F(o + 10u);
  s.height = F(o + 11u);
  s.ext = F(o + 31u) > 0.0;
  if (s.ext) {
    for (var i = 0u; i < 6u; i++) { s.x[i] = F(o + 12u + i); }
    s.x[X_FILM] = F(o + 32u);
    s.filmIor = F(o + 33u);
    s.split = F(o + 34u);
    s.sheen = F3(o + 18u);
    s.sheenRough = F(o + 21u);
    s.difRough = F(o + 22u);
    s.aniso = F(o + 23u);
    s.grain = F(o + 24u);
    s.radius = F3(o + 25u);
    s.sigma = F3(o + 28u);
  }
  return s;
}
fn mixv(v: vec3f, s: vec3f, a: f32, mode: u32) -> vec3f {
  if (mode == 0u) { return v + (s - v) * a; }
  if (mode == 1u) { return v * (1.0 + (s - 1.0) * a); }
  return v + s * a;
}
/// El color de una rampa (dónde empieza y cuántos colores, en `r`) para un valor de la máscara
fn rampAt(r: u32, m: f32) -> vec3f {
  let last = f32(data[r + 1u] - 1u);
  let t = clamp(m, 0.0, 1.0) * last;
  let k = min(floor(t), last - 1.0);
  let c = data[r] + u32(k) * 3u;
  return mix(F3(c), F3(c + 3u), t - k);
}
/// Valor de la máscara de una capa en el punto en curso (`q` = ese punto en el marco del dibujo)
fn layerMask(l: u32, q: vec3f, n: vec3f, tri: u32, lod: u32) -> f32 {
  let m0 = data[l + 12u];
  let m1 = data[l + 13u];
  if (m0 == m1) { return 1.0; }
  return evalMask(m0, m1, q, n, tri, lod);
}
/// La pendiente de la altura en el último punto mirado con `eps`
var<private> GRAD: vec3f;
/// La superficie en un punto. Con `eps`, y si tiene relieve, deja además en GRAD la pendiente de su altura: la de las capas, mirándolas a
/// los dos lados de cada eje; la de las fotos, leída. Todo en una sola pasada y con una sola llamada a la máscara, a propósito: lo que se
/// llama en varios sitios se copia entero en cada uno, y con cuatro copias del intérprete el trazador tardaba el doble en compilar.
fn surfaceAt(slot: u32, p: vec3f, n: vec3f, tri: u32, lod: u32, eps: f32) -> Surf {
  var s = readSurf(slot);
  GRAD = vec3f(0.0);
  let count = data[slot + SLOT_COUNT];
  if (count == 0u && data[slot + SLOT_PIECES] == 0u) { return s; }
  // La pieza se elige una vez: los pasos a los lados no saltan a la vecina
  enter(slot, p, n, tri);
  let q = place();
  let kind = select(0u, data[slot + SLOT_RELIEF], eps > 0.0);
  var l = data[slot + SLOT_LAYERS];
  s.height = 0.0;
  // La altura a cada lado (más y menos, eje por eje), la pendiente de las fotos y cuánto queda sin llenar
  var H: array<f32, 6>;
  var slope: vec3f;
  var bare = 1.0;
  // Con paleta se tiñe antes de la junta, que va encima, o al final
  var dye = NONE;
  if (PIECE != 0u && data[PIECE + 13u] != 0u) { dye = data[PIECE + 15u]; }
  for (var i = 0u; i < count; i++) {
    if (i == dye) { s.color *= F3(frDye); }
    let lift = F(l + 11u);
    let fill = F(l + 25u);
    let sides = select(0u, 6u, (kind & 1u) != 0u && (lift != 0.0 || fill != 0.0));
    var m = 0.0;
    for (var j = 0u; j <= sides; j++) {
      var at = q;
      if (j != 0u) {
        G0 = p;
        G0[(j - 1u) >> 1u] += select(-eps, eps, (j & 1u) == 1u);
        at = place();
      }
      let v = layerMask(l, at, n, tri, select(lod, 0u, j != 0u));
      if (j == 0u) { m = v; }
      else {
        let a = clamp(F(l + 1u) * v, 0.0, 1.0);
        H[j - 1u] = H[j - 1u] * (1.0 - a * fill) + lift * a;
      }
    }
    if (sides != 0u) { G0 = p; }
    var a = clamp(F(l + 1u) * m, 0.0, 1.0);
    if (fill != 0.0) {
      slope *= 1.0 - a * fill;
      bare *= 1.0 - a * fill;
    }
    let fl = data[l];
    let mode = fl & 3u;
    let ph = data[l + 22u];
    if (PHOTOS && ph != 0u && a > 0.0) {
      let has = data[ph + 5u];
      let embossed = (kind & 2u) != 0u && (has & HAS_SLOPE) != 0u && F(ph + 19u) != 0.0;
      a *= photoHere(ph, q, n, tri, WANT_COLOR | WANT_DATA | select(0u, WANT_SLOPE, embossed));
      let holes = data[ph + PH_CUT] != 0u;
      if ((has & HAS_ALPHA) != 0u && !holes) { a *= PHO.alpha; }
      if (a > 0.0) {
        let c = PHO.color * F3(ph + PH_GAIN);
        if ((has & HAS_COLOR) != 0u) { s.color = mixv(s.color, c, a, mode); }
        if ((has & HAS_ROUGH) != 0u) { s.rough = mix(s.rough, clamp(PHO.data.x + F(ph + PH_ROUGH), 0.0, 1.0), a); }
        if ((has & HAS_METAL) != 0u) { s.metallic = mix(s.metallic, PHO.data.y, a); }
        if (holes) { s.opacity = mix(s.opacity, PHO.alpha, a); }
        if (F(ph + PH_GLOW) > 0.0) { s.emit = mix(s.emit, c * F(ph + PH_GLOW), a); }
        if (embossed) {
          // Donde una foto tapa a otra, su relieve la sustituye
          var x = PHO.grad;
          if (PIECE != 0u && data[ph + 6u] <= 3u) {
            var back: vec3f;
            back[frAxis.x] = x.x;
            back[frAxis.y] = x.y;
            back[frAxis.z] = x.z;
            x = back;
          }
          slope += (x - slope) * a;
        }
      }
    }
    // Rampas: la máscara dice qué color toca; cuánto se nota lo dice la cantidad
    if ((fl & L_RAMP) != 0u) { s.color = mixv(s.color, rampAt(l + 20u, m), F(l + 1u), mode); }
    if ((fl & L_EMBERS) != 0u) { s.emit = mixv(s.emit, rampAt(l + 26u, m), F(l + 1u), mode); }
    if (a > 0.0) {
      if ((fl & L_COLOR) != 0u) { s.color = mixv(s.color, F3(l + 2u), a, mode); }
      if ((fl & L_METAL) != 0u) { s.metallic = mixv(vec3f(s.metallic), vec3f(F(l + 5u)), a, mode).x; }
      if ((fl & L_ROUGH) != 0u) { s.rough = mixv(vec3f(s.rough), vec3f(F(l + 6u)), a, mode).x; }
      if ((fl & L_OPACITY) != 0u) { s.opacity = mixv(vec3f(s.opacity), vec3f(F(l + 7u)), a, mode).x; }
      if ((fl & L_TRANS) != 0u) { s.trans = clamp(mixv(vec3f(s.trans), vec3f(F(l + 23u)), a, mode).x, 0.0, 1.0); }
      if ((fl & L_EMIT) != 0u) { s.emit = mixv(s.emit, F3(l + 8u), a, mode); }
      s.height = s.height * (1.0 - a * fill) + a * lift;
      if ((fl & L_FILM) != 0u) { s.x[X_FILM] = clamp(mixv(vec3f(s.x[X_FILM]), vec3f(F(l + 24u)), a, mode).x, 0.0, 1.0); }
      if ((fl & L_EXTRAS) != 0u) {
        for (var k = 0u; k < 6u; k++) {
          if ((fl & (L_EXTRA << k)) != 0u) { s.x[k] = clamp(mixv(vec3f(s.x[k]), vec3f(F(l + 14u + k)), a, mode).x, 0.0, 1.0); }
        }
      }
    }
    l += LAYER_STRIDE;
  }
  if (dye == count) { s.color *= F3(frDye); }
  if (PIECE != 0u) {
    s.color *= frTone;
    if (data[PIECE + 12u] != 0u) { s.grain = f32(frAxis.z); }
  }
  s.color = max(s.color, vec3f(0.0));
  s.emit = max(s.emit, vec3f(0.0));
  s.metallic = clamp(s.metallic, 0.0, 1.0);
  s.rough = clamp(s.rough, 0.0, 1.0);
  s.opacity = clamp(s.opacity, 0.0, 1.0);
  if (kind != 0u) {
    GRAD = vec3f(H[0] - H[1], H[2] - H[3], H[4] - H[5]) / (2.0 * eps) + slope;
    if (PIECE != 0u) {
      GRAD[frAxis.x] += frTilt.x * bare;
      GRAD[frAxis.z] += frTilt.y * bare;
    }
  }
  return s;
}
