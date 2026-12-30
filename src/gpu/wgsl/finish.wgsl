// El acabado de un dibujo, lo que en un anime es la composición. Recibe la imagen dibujada y de qué está hecho cada píxel (`peel` en draw.wgsl), y va en el orden de un
// estudio: bruma y sombra sobre cada cosa (sort), desenfoque por capas (push, pull, bokeh, fore, stack), el degradado y la luz que se derrama (spill), resplandor, difusión y
// etalonado (tone) y, ya sobre la imagen, aberración, viñeta y grano (press). Hasta `tone` todo es luz, en lineal; desde ahí, colores como se ven.
// Lo lleva src/draw/lab.ts.

struct Look {
  size: vec2u, flags: u32, seed: u32,
  // La imagen entera de la que esta es un trozo, y dónde cae
  whole: vec2f, corner: vec2f,
  // Entre qué distancias está nítido, lo que tarda en dejar de contar como enfocado, y el radio del círculo de lo muy lejano, en píxeles
  near: f32, far: f32, fade: f32, blur: f32,
  // El fondo; el círculo más grande de lo que está delante del foco; y lo que mide aquí un píxel de una imagen de 1080
  top: vec3f, most: f32,
  bottom: vec3f, px: f32,
  haze: vec3f, hazeAmount: f32,
  hazeNear: f32, hazeFar: f32, diffusion: f32, vignette: f32,
  lightAt: vec2f, lightSize: f32, lightAmount: f32,
  light: vec3f, grain: f32,
  shadeAt: vec2f, shadeSize: f32, shadeAmount: f32,
  shade: vec3f, split: f32,
  airTop: vec3f, airAmount: f32,
  airBottom: vec3f, glow: f32,
  shadows: vec3f, airSubject: f32,
  mids: vec3f, gap1: f32,
  highs: vec3f, gap2: f32,
  // Dónde ha quedado en `desk` lo de detrás ya desenfocado (entero, y a tamaño reducido: dónde, ancho y alto), lo de delante, y las copias borrosas (dónde, ancho, alto y
  // cuántas veces más pequeñas): la de lo enfocado, y las dos de la difusión
  back: vec4u, fore: vec4u, edge: vec4u, soft: vec4u, wide: vec4u,
  backScale: u32, foreScale: u32,
  // Lo que se pide de esta imagen, si se ha dibujado de más: dos esquinas, dieciséis bits por número
  first: u32, last: u32,
  // El sol dentro de la imagen, y la pincelada; puntas, reflejos y giro de su estrella, y la viveza
  flareAt: vec2f, flareSize: f32, flareAmount: f32,
  flare: vec3f, brush: f32,
  rays: f32, ghosts: f32, turn: f32, vivid: f32,
}
const F_CLEAR = 1u;
const F_FOCUS = 2u;
const F_SCREEN = 4u;
const F_GRADE = 8u;
/// Lo que cambia de una pasada a otra: de qué piso se lee y en cuál se escribe (la palabra donde empieza y lo que mide), y a qué escala
struct Step { from0: u32, fromW: u32, fromH: u32, to: u32, toW: u32, toH: u32, scale: u32, kind: u32, a: f32, b: f32, c: f32, d: f32 }

@group(0) @binding(0) var<uniform> L: Look;
@group(0) @binding(1) var<uniform> P: Step;
@group(0) @binding(2) var<storage, read> film: array<f32>;
/// De cada píxel, en medias precisiones: lo que está en el foco (color por lo que tapa, y cuánto tapa), lo que está delante de él (lo mismo) y, en una palabra, el círculo
/// de esto último y cuánto del píxel cuenta como enfocado. Cinco palabras
@group(0) @binding(3) var<storage, read_write> cels: array<u32>;
/// La mesa: las capas a tamaños cada vez menores y lo ya desenfocado, todo en medias precisiones
@group(0) @binding(4) var<storage, read_write> desk: array<u32>;
@group(0) @binding(5) var<storage, read_write> image: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(7) var<storage, read_write> tally: array<atomic<u32>>;

const PI = 3.14159265358979;
const FAR = 1e30;
const MOST = vec4f(65000.0);

fn pack4(v: vec4f) -> vec2u { let c = min(v, MOST); return vec2u(pack2x16float(c.xy), pack2x16float(c.zw)); }
fn unpack4(v: vec2u) -> vec4f { return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)); }
fn four(at: u32) -> vec4f { return unpack4(vec2u(desk[at], desk[at + 1u])); }
fn putFour(at: u32, v: vec4f) { let p = pack4(v); desk[at] = p.x; desk[at + 1u] = p.y; }
fn celAt(at: u32) -> vec4f { return unpack4(vec2u(cels[at], cels[at + 1u])); }

/// Un punto de una capa: color por lo que tapa y cuánto tapa, qué parte se conoce (lo demás está detrás de otra cosa) y el radio de su círculo
struct Bit { c: vec4f, known: f32, coc: f32 }
fn bit(at: u32, w: u32, x: u32, y: u32) -> Bit {
  let o = at + (y * w + x) * 3u;
  let m = unpack2x16float(desk[o + 2u]);
  return Bit(four(o), m.x, m.y);
}
fn putBit(at: u32, w: u32, x: u32, y: u32, b: Bit) {
  let o = at + (y * w + x) * 3u;
  putFour(o, b.c);
  desk[o + 2u] = pack2x16float(vec2f(b.known, b.coc));
}

fn shown(v: vec3f) -> vec3f { let c = saturate(v); return select(1.055 * pow(max(c, vec3f(1e-12)), vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)); }
fn light(v: vec3f) -> vec3f { return select(pow((v + 0.055) / 1.055, vec3f(2.4)), v / 12.92, v <= vec3f(0.04045)); }
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn screen(a: vec3f, b: vec3f) -> vec3f { return 1.0 - (1.0 - a) * (1.0 - b); }
fn placeOf(p: vec2u) -> vec2f { return (vec2f(p) + 0.5 + L.corner) / L.whole; }
/// Lo que hay entre dos sitios de la imagen, en altos de ella
fn apart(a: vec2f, b: vec2f) -> f32 { return length((a - b) * vec2f(L.whole.x / L.whole.y, 1.0)); }

// ------------------------------------------------------------------ bruma, sombra y reparto en capas

struct Pile { mid: vec4f, front: vec4f, frontCoc: f32, back: vec4f, known: f32, backCoc: f32, inFocus: f32 }
var<private> pile: Pile;
/// Pone una superficie en su capa. Lo que tapa (`cover`) y su opacidad (`c.a`) solo son distintos en un fondo transparente: no hay nada, pero se sabe
fn lay(c: vec4f, cover: f32, far: f32, dim: vec3f) {
  if (cover <= 0.0) { return; }
  var k = c;
  if (L.hazeAmount > 0.0) { k = vec4f(mix(k.rgb, L.haze * k.a, L.hazeAmount * clamp((far - L.hazeNear) / (L.hazeFar - L.hazeNear), 0.0, 1.0)), k.a); }
  var sharp = 1.0;
  if ((L.flags & F_FOCUS) != 0u) { sharp = 1.0 - smoothstep(0.0, L.fade, max(L.near - far, far - L.far)); }
  k = vec4f(k.rgb * mix(vec3f(1.0), dim, sharp), k.a);
  pile.inFocus += cover * sharp;
  if (far > L.far) {
    // Si en el píxel hay dos cosas, manda el círculo de la de delante: con la media, el borde de algo casi enfocado se correría por el cielo. Las cosas llegan de cerca a lejos
    let coc = L.blur * (1.0 - L.far / far);
    pile.backCoc = mix(coc, pile.backCoc, min(1.0, 4.0 * pile.known));
    pile.back += k;
    pile.known += cover;
  } else if (far < L.near) {
    pile.front += k;
    pile.frontCoc += cover * min(L.most, L.blur * (L.near / far - 1.0));
  } else { pile.mid += k; }
}
@compute @workgroup_size(8, 8)
fn sort(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  let at = placeOf(id.xy);
  let sum = vec4f(film[i * 4u], film[i * 4u + 1u], film[i * 4u + 2u], film[i * 4u + 3u]);
  let o = L.size.x * L.size.y * 4u + i * 6u;
  let front = vec4f(film[o], film[o + 1u], film[o + 2u], film[o + 3u]);
  let back = max(sum - front, vec4f(0.0));
  if (all(id.xy >= vec2u(L.first & 0xffffu, L.first >> 16u)) && all(id.xy < vec2u(L.last & 0xffffu, L.last >> 16u))) { atomicAdd(&tally[0], u32(round(sum.a * 64.0))); }
  var dim = vec3f(1.0);
  if (L.shadeAmount > 0.0) {
    // Se multiplica como se ve, no como luz: así `amount` es lo que se nota
    let k = L.shadeAmount * smoothstep(0.0, 1.0, apart(at, L.shadeAt) / L.shadeSize);
    dim = pow(mix(vec3f(1.0), L.shade, k), vec3f(2.2));
  }
  lay(front, front.a, film[o + 4u], dim);
  // Los restos de restar no son nada
  if (back.a > 1e-4) { lay(back, back.a, film[o + 5u], dim); }
  let rest = max(0.0, 1.0 - sum.a);
  let clear = (L.flags & F_CLEAR) != 0u;
  lay(select(vec4f(mix(L.top, L.bottom, at.y), 1.0) * rest, vec4f(0.0), clear), select(0.0, rest, rest > 1e-4), FAR, dim);
  let m = pack4(pile.mid);
  let f = pack4(pile.front);
  cels[i * 5u] = m.x;
  cels[i * 5u + 1u] = m.y;
  cels[i * 5u + 2u] = f.x;
  cels[i * 5u + 3u] = f.y;
  cels[i * 5u + 4u] = pack2x16float(vec2f(pile.frontCoc / max(pile.front.a, 1e-6), pile.inFocus));
  // Sin desenfoque no hay capas que valgan: lo mismo que había
  if (L.blur <= 0.0) { image[i] = pack4(pile.mid + pile.back + pile.front); }
  else { putBit(0u, L.size.x, id.x, id.y, Bit(pile.back, pile.known, pile.backCoc)); }
}

// ------------------------------------------------------------------ rellenar lo que no se ve de una capa

/// A la mitad: la media de lo que se conoce
@compute @workgroup_size(8, 8)
fn push(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var s = Bit(vec4f(0.0), 0.0, 0.0);
  for (var k = 0u; k < 4u; k++) {
    let x = id.x * 2u + (k & 1u);
    let y = id.y * 2u + (k >> 1u);
    if (x >= P.fromW || y >= P.fromH) { continue; }
    let b = bit(P.from0, P.fromW, x, y);
    s.c += b.c;
    s.known += b.known;
    s.coc += b.coc * b.known;
  }
  if (s.known > 0.0) {
    let to = min(1.0, s.known) / s.known;
    s = Bit(s.c * to, s.known * to, s.coc / s.known);
  }
  putBit(P.to, P.toW, id.x, id.y, s);
}
/// Y de vuelta: donde no se conocía, lo del piso de abajo
@compute @workgroup_size(8, 8)
fn pull(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var me = bit(P.to, P.toW, id.x, id.y);
  if (me.known >= 1.0) { return; }
  let f = max((vec2f(id.xy) - 0.5) * 0.5, vec2f(0.0));
  let a = vec2u(f);
  let t = f - vec2f(a);
  var up = Bit(vec4f(0.0), 0.0, 0.0);
  for (var k = 0u; k < 4u; k++) {
    let q = vec2u(k & 1u, k >> 1u);
    let w = select(1.0 - t.x, t.x, q.x == 1u) * select(1.0 - t.y, t.y, q.y == 1u);
    let p = min(a + q, vec2u(P.fromW, P.fromH) - 1u);
    let b = bit(P.from0, P.fromW, p.x, p.y);
    up.c += b.c * w;
    up.known += b.known * w;
    up.coc += b.coc * b.known * w;
  }
  if (up.known <= 0.0) { return; }
  let miss = (1.0 - me.known) / up.known;
  putBit(P.to, P.toW, id.x, id.y, Bit(me.c + up.c * miss, 1.0, me.coc * me.known + up.coc * miss));
}

// ------------------------------------------------------------------ desenfoque

/// Lo de detrás, a tamaño reducido y ya relleno. En cada cuadro cuenta lo que está borroso, y solo si no hay nada así, lo demás: lo casi enfocado no se corre por el cielo
@compute @workgroup_size(8, 8)
fn thinBack(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var sum = Bit(vec4f(0.0), 0.0, 0.0);
  let s = f32(P.scale);
  for (var j = 0u; j < P.scale; j++) {
    for (var i = 0u; i < P.scale; i++) {
      let p = min(id.xy * P.scale + vec2u(i, j), L.size - 1u);
      let b = bit(0u, L.size.x, p.x, p.y);
      let w = 1e-3 + smoothstep(0.5 * s, 2.0 * s, b.coc);
      sum.c += b.c * w;
      sum.coc += b.coc * w;
      sum.known += w;
    }
  }
  putBit(P.to, P.toW, id.x, id.y, Bit(sum.c / sum.known, 1.0, sum.coc / sum.known));
}
/// Lo que ocupa un círculo de ese radio, con el borde suavizado un píxel
fn discOf(r: f32) -> f32 { return max(r + 0.5, PI * (r * r + 1.0 / 12.0)); }

/// Lo de detrás del foco. Cada punto reparte su luz en su círculo; aquí se mira al revés, de quién cae algo en este. Lo que está más lejos que este punto está más borroso, pero
/// asoma por detrás de él: no entra más de lo que él mismo se abre
@compute @workgroup_size(8, 8)
fn bokeh(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let to = P.to + (id.y * P.toW + id.x) * 2u;
  let me = bit(P.from0, P.fromW, id.x, id.y);
  // Entero solo hace falta donde el círculo es pequeño y no lo tapa lo enfocado
  if (P.kind == 0u && ((P.a > 0.0 && me.coc >= P.a) || celAt((id.y * P.toW + id.x) * 5u).a > 0.9995)) {
    putFour(to, vec4f(0.0));
    return;
  }
  let s = f32(P.scale);
  let c = me.coc / s;
  let r = i32(floor(c + 0.5));
  var sum = vec4f(0.0);
  var all = 0.0;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let far = length(vec2f(f32(i), f32(j)));
      if (far >= c + 0.5) { continue; }
      let q = vec2i(id.xy) + vec2i(i, j);
      if (q.x < 0 || q.y < 0 || q.x >= i32(P.fromW) || q.y >= i32(P.fromH)) { continue; }
      let b = bit(P.from0, P.fromW, u32(q.x), u32(q.y));
      let k = min(b.coc / s, c);
      let w = clamp(k + 0.5 - far, 0.0, 1.0) / discOf(k) * b.known;
      sum += b.c * w;
      all += w;
    }
  }
  putFour(to, select(vec4f(0.0), sum / all, all > 0.0));
}

/// Qué parte de lo de delante se desenfoca a tamaño reducido, según su círculo
fn reduced(coc: f32) -> f32 { return select(0.0, smoothstep(f32(L.foreScale), 2.0 * f32(L.foreScale), coc), L.foreScale > 1u); }
/// Lo de delante, a tamaño reducido
@compute @workgroup_size(8, 8)
fn thinFore(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var sum = vec4f(0.0);
  var coc = 0.0;
  for (var j = 0u; j < P.scale; j++) {
    for (var i = 0u; i < P.scale; i++) {
      let p = min(id.xy * P.scale + vec2u(i, j), L.size - 1u);
      let o = (p.y * L.size.x + p.x) * 5u;
      let c = celAt(o + 2u);
      let r = unpack2x16float(cels[o + 4u]).x;
      let w = reduced(r);
      sum += c * w;
      coc += r * c.a * w;
    }
  }
  putBit(P.to, P.toW, id.x, id.y, Bit(sum / f32(P.scale * P.scale), 1.0, coc / max(sum.a, 1e-6)));
}
const TILE = 16u;
/// El círculo más grande de cada baldosa de lo de delante; y, después, el que llega a cada una desde las de alrededor: casi siempre ninguno, y no hay nada que buscar
@compute @workgroup_size(8, 8)
fn tiles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var most = -1.0;
  for (var j = 0u; j < TILE; j++) {
    for (var i = 0u; i < TILE; i++) {
      let p = id.xy * TILE + vec2u(i, j);
      if (p.x >= L.size.x || p.y >= L.size.y) { continue; }
      let o = (p.y * L.size.x + p.x) * 5u;
      if ((cels[o + 3u] >> 16u) != 0u) { most = max(most, unpack2x16float(cels[o + 4u]).x); }
    }
  }
  desk[P.to + id.y * P.toW + id.x] = bitcast<u32>(most);
}
@compute @workgroup_size(8, 8)
fn reachTiles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let r = i32(ceil((L.most + 1.0) / f32(TILE)));
  var most = -1.0;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let q = vec2i(id.xy) + vec2i(i, j);
      if (q.x < 0 || q.y < 0 || q.x >= i32(P.fromW) || q.y >= i32(P.fromH)) { continue; }
      let c = bitcast<f32>(desk[P.from0 + u32(q.y) * P.fromW + u32(q.x)]);
      let gap = f32(TILE) * length(max(abs(vec2f(f32(i), f32(j))) - 1.0, vec2f(0.0)));
      if (c >= 0.0 && c + 0.5 >= gap) { most = max(most, c); }
    }
  }
  desk[P.to + id.y * P.toW + id.x] = bitcast<u32>(most);
}
/// Lo de delante del foco: se derrama por encima de lo demás, y su borde se vuelve transparente. `P.a`: dónde está el alcance de cada baldosa, en `P.kind` lo que mide una fila
@compute @workgroup_size(8, 8)
fn fore(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let to = P.to + (id.y * P.toW + id.x) * 2u;
  let whole = P.scale == 1u;
  let s = f32(P.scale);
  let t = min(id.xy * P.scale, L.size - 1u) / TILE;
  var most = bitcast<f32>(desk[P.kind + t.y * u32(P.a) + t.x]);
  if (most < 0.0) {
    putFour(to, vec4f(0.0));
    return;
  }
  if (whole && L.foreScale > 1u) { most = min(most, 2.0 * f32(L.foreScale)); }
  let r = i32(floor(most / s + 0.5));
  var sum = vec4f(0.0);
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let q = vec2i(id.xy) + vec2i(i, j);
      if (q.x < 0 || q.y < 0 || q.x >= i32(P.toW) || q.y >= i32(P.toH)) { continue; }
      var c = vec4f(0.0);
      var k = 0.0;
      if (whole) {
        let o = (u32(q.y) * L.size.x + u32(q.x)) * 5u;
        c = celAt(o + 2u);
        k = unpack2x16float(cels[o + 4u]).x;
        c *= 1.0 - reduced(k);
      } else {
        let b = bit(P.from0, P.fromW, u32(q.x), u32(q.y));
        c = b.c;
        k = b.coc / s;
      }
      sum += c * clamp(k + 0.5 - length(vec2f(f32(i), f32(j))), 0.0, 1.0) / discOf(k);
    }
  }
  putFour(to, sum);
}

/// Una copia pequeña, agrandada con una curva suave: sin ella se verían los cuadros
fn grown(at: u32, w: u32, h: u32, scale: f32, p: vec2u) -> vec4f {
  let f = (vec2f(p) + 0.5) / scale - 0.5;
  let a = floor(f);
  let t = f - a;
  let u = 1.0 - t;
  let wx = array<f32, 4>(u.x * u.x * u.x / 6.0, (4.0 - 6.0 * t.x * t.x + 3.0 * t.x * t.x * t.x) / 6.0, (4.0 - 6.0 * u.x * u.x + 3.0 * u.x * u.x * u.x) / 6.0, t.x * t.x * t.x / 6.0);
  let wy = array<f32, 4>(u.y * u.y * u.y / 6.0, (4.0 - 6.0 * t.y * t.y + 3.0 * t.y * t.y * t.y) / 6.0, (4.0 - 6.0 * u.y * u.y + 3.0 * u.y * u.y * u.y) / 6.0, t.y * t.y * t.y / 6.0);
  var sum = vec4f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let q = clamp(vec2i(a) + vec2i(i, j) - 1, vec2i(0), vec2i(i32(w), i32(h)) - 1);
      sum += four(at + (u32(q.y) * w + u32(q.x)) * 2u) * wx[i] * wy[j];
    }
  }
  return sum;
}
/// Lo enfocado, nítido, encima de lo de detrás. `P.kind` 1: y encima de todo, lo de delante, con lo que él tapaba ya rellenado
@compute @workgroup_size(8, 8)
fn stack(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  if (P.kind == 0u) {
    let mid = celAt(i * 5u);
    var under = vec4f(0.0);
    if (mid.a <= 0.9995) {
      let s = f32(L.backScale);
      let t = select(0.0, smoothstep(s, 2.0 * s, bit(0u, L.size.x, id.x, id.y).coc), L.backScale > 1u);
      if (t < 1.0) { under += four(L.back.x + i * 2u) * (1.0 - t); }
      if (t > 0.0) { under += grown(L.back.y, L.back.z, L.back.w, s, id.xy) * t; }
    }
    // Lo que tapa algo de delante no se sabe: lo enfocado y lo de atrás se reparten solo lo que se ve
    let seen = max(1e-3, 1.0 - celAt(i * 5u + 2u).a);
    let part = mid / select(max(seen, mid.a), 1.0, seen > 0.9995);
    image[i] = pack4(part + under * (1.0 - min(1.0, part.a)));
    return;
  }
  var over = four(L.fore.x + i * 2u);
  if (L.foreScale > 1u) { over += grown(L.fore.y, L.fore.z, L.fore.w, f32(L.foreScale), id.xy); }
  over /= max(1.0, over.a);
  image[i] = pack4(over + bit(0u, L.size.x, id.x, id.y).c * (1.0 - over.a));
}
/// Lo compuesto hasta aquí, menos lo que tapa lo de delante: para rellenarlo
@compute @workgroup_size(8, 8)
fn uncover(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  let open = 1.0 - min(1.0, celAt(i * 5u + 2u).a);
  putBit(0u, L.size.x, id.x, id.y, Bit(unpack4(image[i]) * open, open, 0.0));
}

// ------------------------------------------------------------------ copias borrosas

/// Una copia pequeña de lo que se va a emborronar. `P.kind` 0: cuánto del píxel no está en el foco; 1: la imagen como se ve, con más peso en lo claro
@compute @workgroup_size(8, 8)
fn thin(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var sum = vec4f(0.0);
  for (var j = 0u; j < P.scale; j++) {
    for (var i = 0u; i < P.scale; i++) {
      let p = min(id.xy * P.scale + vec2u(i, j), L.size - 1u);
      let n = p.y * L.size.x + p.x;
      if (P.kind == 0u) { sum.a += 1.0 - unpack2x16float(cels[n * 5u + 4u]).y; }
      else {
        let c = unpack4(image[n]);
        let v = shown(c.rgb / max(c.a, 1e-6));
        sum += vec4f(v * smoothstep(0.1, 0.9, lum(v)) * min(1.0, c.a), 0.0);
      }
    }
  }
  putFour(P.to + (id.y * P.toW + id.x) * 2u, sum / f32(P.scale * P.scale));
}
/// Campana de Gauss, primero a lo ancho y luego a lo alto (`P.kind`). `P.a`: lo ancha que es
@compute @workgroup_size(8, 8)
fn smear(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let r = i32(ceil(3.0 * P.a));
  let way = select(vec2i(1, 0), vec2i(0, 1), P.kind == 1u);
  var sum = vec4f(0.0);
  var all = 0.0;
  for (var k = -r; k <= r; k++) {
    let q = clamp(vec2i(id.xy) + way * k, vec2i(0), vec2i(i32(P.toW), i32(P.toH)) - 1);
    let w = exp(-0.5 * f32(k * k) / (P.a * P.a));
    sum += four(P.from0 + (u32(q.y) * P.toW + u32(q.x)) * 2u) * w;
    all += w;
  }
  putFour(P.to + (id.y * P.toW + id.x) * 2u, sum / all);
}

// ------------------------------------------------------------------ pincelada

fn inked(p: vec2i) -> vec3f { let q = clamp(p, vec2i(0), vec2i(L.size) - 1); let c = unpack4(image[u32(q.y) * L.size.x + u32(q.x)]); return shown(c.rgb / max(c.a, 1e-6)); }
/// Un filtro de Kuwahara que se alarga por donde van las formas: de ocho trozos alrededor de un punto se queda con los más lisos. Lo menudo se junta en un toque y los bordes siguen vivos
@compute @workgroup_size(8, 8)
fn dab(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let me = vec2i(id.xy);
  let had = unpack4(image[id.y * L.size.x + id.x]);
  // Hacia dónde van las formas aquí
  var e = 0.0;
  var f = 0.0;
  var g = 0.0;
  let gap = max(1, i32(round(L.px)));
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let q = me + vec2i(i, j) * gap;
      let dx = lum(inked(q + vec2i(gap, 0))) - lum(inked(q - vec2i(gap, 0)));
      let dy = lum(inked(q + vec2i(0, gap))) - lum(inked(q - vec2i(0, gap)));
      e += dx * dx;
      f += dx * dy;
      g += dy * dy;
    }
  }
  let root = sqrt((e - g) * (e - g) + 4.0 * f * f);
  let along = select(vec2f(0.0, 1.0), normalize(vec2f(-2.0 * f, e - g + root)), abs(f) > 1e-7);
  let way = select(along, select(vec2f(1.0, 0.0), vec2f(0.0, 1.0), e > g), abs(f) <= 1e-7);
  let long = select(0.0, root / (e + g), e + g > 1e-7);
  let r = (1.2 + 4.6 * L.brush) * L.px;
  let a = r * (1.0 + 0.9 * long);
  let b = r / (1.0 + 0.9 * long);
  var mean: array<vec4f, 8>;
  var twice: array<f32, 8>;
  let R = i32(ceil(a));
  for (var j = -R; j <= R; j++) {
    for (var i = -R; i <= R; i++) {
      let d = vec2f(f32(i), f32(j));
      let q = vec2f(dot(d, way) / a, dot(d, vec2f(-way.y, way.x)) / b);
      let l2 = dot(q, q);
      if (l2 > 1.0) { continue; }
      let c = inked(me + vec2i(i, j));
      let v = lum(c);
      let turn = (atan2(q.y, q.x) / (2.0 * PI) + 1.0) * 8.0;
      let s = u32(floor(turn)) % 8u;
      let t = turn - floor(turn);
      let w = exp(-2.2 * l2);
      if (i == 0 && j == 0) { for (var k = 0; k < 8; k++) { mean[k] += vec4f(c, 1.0); twice[k] += v * v; } continue; }
      mean[s] += vec4f(c, 1.0) * w * (1.0 - t);
      twice[s] += v * v * w * (1.0 - t);
      mean[(s + 1u) % 8u] += vec4f(c, 1.0) * w * t;
      twice[(s + 1u) % 8u] += v * v * w * t;
    }
  }
  var sum = vec4f(0.0);
  for (var k = 0; k < 8; k++) {
    let m = mean[k].rgb / mean[k].w;
    let v = lum(m);
    let rough = sqrt(max(0.0, twice[k] / mean[k].w - v * v));
    let x = 1.0 / (1.0 + pow(rough * 255.0 * 0.32, 5.0));
    sum += vec4f(m, 1.0) * x;
  }
  let c = select(shown(had.rgb / max(had.a, 1e-6)), sum.rgb / sum.w, sum.w > 1e-12);
  // Lo que da más luz que el papel, como estaba
  let was = had.rgb / max(had.a, 1e-6);
  putFour(P.to + (id.y * P.toW + id.x) * 2u, vec4f(mix(light(c), was, smoothstep(0.9, 1.3, max(was.x, max(was.y, was.z)))) * had.a, had.a));
}
@compute @workgroup_size(8, 8)
fn lift(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  image[i] = pack4(four(P.from0 + i * 2u));
}

// ------------------------------------------------------------------ el sol en la lente

/// Cuánto del disco del sol se ve: lo que en su sitio da mucha más luz que un papel
@compute @workgroup_size(8, 8)
fn gauge(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  if (apart(placeOf(id.xy), L.flareAt) > 0.006) { return; }
  let c = unpack4(image[id.y * L.size.x + id.x]);
  atomicAdd(&tally[2], 1u);
  if (max(c.x, max(c.y, c.z)) > 2.5) { atomicAdd(&tally[1], 1u); }
}
fn blaze(at: vec2f) -> vec3f {
  let all = atomicLoad(&tally[2]);
  // Fuera de la imagen se da por visto
  let seen = select(1.0, f32(atomicLoad(&tally[1])) / f32(max(1u, all)), all > 0u);
  if (seen <= 0.0) { return vec3f(0.0); }
  let d = (at - L.flareAt) * vec2f(L.whole.x / L.whole.y, 1.0) / L.flareSize;
  let r = length(d) + 1e-5;
  let a = atan2(d.y, d.x) + L.turn;
  var v = 0.0016 / (r * r + 0.0009) * exp(-r * 7.0) + 0.16 * exp(-r * 9.0);
  if (L.rays > 0.0) {
    // Dos juegos de puntas, unas largas y otras cortas
    let k = abs(cos(a * L.rays * 0.5));
    let m = abs(cos(a * L.rays * 0.5 + 1.1 * PI / 2.0));
    v += pow(k, 60.0 + 900.0 * r) * 1.5 * exp(-r * 15.0) + pow(m, 80.0 + 1400.0 * r) * 0.7 * exp(-r * 24.0);
  }
  var c = L.flare * v;
  if (L.ghosts > 0.0) {
    let axis = vec2f(0.5) - L.flareAt;
    let where0 = array<f32, 7>(0.17, 0.27, 0.34, 0.52, 0.78, 1.15, 1.5);
    let size = array<f32, 7>(0.012, 0.018, 0.009, 0.022, 0.012, 0.03, 0.045);
    let hue = array<vec3f, 7>(vec3f(1.0, 0.25, 0.5), vec3f(0.5, 1.0, 0.35), vec3f(1.0, 0.5, 0.2), vec3f(1.0, 0.25, 0.4), vec3f(0.3, 0.8, 1.0), vec3f(0.35, 0.6, 1.0), vec3f(0.3, 0.9, 0.8));
    for (var i = 0; i < 7; i++) {
      let q = apart(at, L.flareAt + axis * where0[i]) / size[i];
      c += hue[i] * L.ghosts * (select(0.24, 0.06, i > 4) * smoothstep(1.0, 0.75, q) * (0.45 + 0.55 * q * q));
    }
  }
  return c * L.flareAmount * seen * 1.6;
}

// ------------------------------------------------------------------ luz

/// El degradado sobre toda la imagen y, después, la luz que se derrama: así lo que la da no se apaga con lo demás. La luz va entera en el fondo y en los bordes de lo enfocado,
/// por donde lo rodea; por dentro, solo un velo
@compute @workgroup_size(8, 8)
fn spill(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  let c = unpack4(image[i]);
  if (c.a <= 0.0) { return; }
  let at = placeOf(id.xy);
  let was = c.rgb / c.a;
  let sharp = select(0.0, unpack2x16float(cels[i * 5u + 4u]).y, (L.flags & F_FOCUS) != 0u);
  var v = shown(was);
  if (L.airAmount > 0.0) {
    let hue = mix(L.airTop, L.airBottom, clamp(at.y, 0.0, 1.0));
    let k = L.airAmount * mix(1.0, L.airSubject, sharp);
    if ((L.flags & F_SCREEN) != 0u) { v = screen(v, hue * k); }
    else { v *= mix(vec3f(1.0), hue, k); }
  }
  if (L.lightAmount > 0.0) {
    let r = apart(at, L.lightAt) / L.lightSize;
    let all = L.lightAmount / (1.0 + r * r);
    var veil = all;
    if (sharp > 0.0) {
      // Lo que ya le da la luz (el filo del hombro) se enciende; lo oscuro solo se lava en el borde
      v *= 1.0 + L.light * all * sharp;
      veil *= mix(1.0, 0.16 + 1.68 * grown(L.edge.x, L.edge.y, L.edge.z, f32(L.edge.w), id.xy).a, sharp);
    }
    v = screen(min(v, vec3f(1.0)), L.light * veil);
  }
  // Lo que da más luz que un papel blanco se queda como está: el color entero, que por partes cambiaría de tono
  image[i] = pack4(vec4f(mix(light(v), was, smoothstep(0.9, 1.5, max(was.x, max(was.y, was.z)))) * c.a, c.a));
}

/// Lo que emite: lo que pasa de un papel blanco. Entra poco a poco, para que nada parpadee al cruzar la raya
@compute @workgroup_size(8, 8)
fn hot(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let c = unpack4(image[id.y * P.toW + id.x]);
  putBit(P.to, P.toW, id.x, id.y, Bit(vec4f(c.rgb * smoothstep(1.0, 1.25, max(c.x, max(c.y, c.z))), 0.0), 0.0, 0.0));
}
/// El resplandor de post.ts: a la mitad cada vez, con un filtro 1-3-3-1…
@compute @workgroup_size(8, 8)
fn shrink(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  var c = vec4f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let q = vec2u(clamp(vec2i(id.xy) * 2 + vec2i(i, j) - 1, vec2i(0), vec2i(i32(P.fromW), i32(P.fromH)) - 1));
      c += four(P.from0 + (q.y * P.fromW + q.x) * 3u) * select(1.0, 3.0, i == 1 || i == 2) * select(1.0, 3.0, j == 1 || j == 2);
    }
  }
  putFour(P.to + (id.y * P.toW + id.x) * 3u, c / 64.0);
}
/// …y vuelta a sumar: lo propio y lo del piso de abajo, agrandado
@compute @workgroup_size(8, 8)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.toW || id.y >= P.toH) { return; }
  let f = max((vec2f(id.xy) - 0.5) * 0.5, vec2f(0.0));
  let a = vec2u(f);
  let b = min(a + 1u, vec2u(P.fromW, P.fromH) - 1u);
  let t = f - vec2f(a);
  let wide = mix(mix(four(P.from0 + (a.y * P.fromW + a.x) * 3u), four(P.from0 + (b.y * P.fromW + a.x) * 3u), t.y), mix(four(P.from0 + (a.y * P.fromW + b.x) * 3u), four(P.from0 + (b.y * P.fromW + b.x) * 3u), t.y), t.x);
  let to = P.to + (id.y * P.toW + id.x) * 3u;
  putFour(to, four(to) * P.a + wide * P.b);
}

// ------------------------------------------------------------------ color

@compute @workgroup_size(8, 8)
fn tone(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  var c = unpack4(image[i]);
  if (L.glow > 0.0) {
    let more = four(i * 3u).rgb * L.glow;
    c = vec4f(c.rgb + more, min(1.0, c.a + max(more.x, max(more.y, more.z))));
  }
  if (L.flareAmount > 0.0) { c = vec4f(c.rgb + blaze(placeOf(id.xy)) * c.a, c.a); }
  // Lo que se pasa de claro no se recorta canal a canal, que cambiaría de color: guarda el suyo y se va hacia el blanco
  var v = c.rgb / max(c.a, 1e-6);
  let peak = max(v.x, max(v.y, v.z));
  if (peak > 1.0) { v = mix(v / peak, vec3f(1.0), 1.0 - 1.0 / (1.0 + 0.06 * (peak - 1.0))); }
  v = shown(v);
  if (L.diffusion > 0.0) {
    let veil = mix(grown(L.soft.x, L.soft.y, L.soft.z, f32(L.soft.w), id.xy).rgb, grown(L.wide.x, L.wide.y, L.wide.z, f32(L.wide.w), id.xy).rgb, 0.45);
    v = screen(v, saturate(veil * L.diffusion));
  }
  if ((L.flags & F_GRADE) != 0u) {
    let l = lum(v);
    let low = 1.0 - smoothstep(0.05, 0.5, l);
    let high = smoothstep(0.45, 1.0, l);
    // Lo negro casi no se tiñe: si no, deja de serlo y la imagen se queda sin peso
    v = saturate(v + (L.shadows * low + L.mids * (1.0 - low) * (1.0 - high) + L.highs * high) * mix(0.2, 1.0, smoothstep(0.0, 0.25, l)));
    // Teñir no aclara ni oscurece, tampoco cuando un color se sale por arriba o por abajo
    v = saturate(v + l - lum(v));
  }
  if (L.vivid != 0.0) {
    let l = lum(v);
    let much = max(v.x, max(v.y, v.z)) - min(v.x, min(v.y, v.z));
    v = saturate(l + (v - l) * (1.0 + L.vivid * select(1.0, 1.0 - 0.6 * much, L.vivid > 0.0)));
  }
  image[i] = pack4(vec4f(v, c.a));
}

fn chance(p: vec2i, k: u32) -> f32 {
  var h = (u32(p.x + 4096) * 0x9e3779b1u) ^ (u32(p.y + 4096) * 0x85ebca6bu) ^ (k * 0xc2b2ae35u);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  h *= 0x297a2d39u;
  h ^= h >> 15u;
  return f32(h >> 8u) / 16777216.0;
}
/// Un punto entre píxeles de la imagen ya en color
fn sampled(p: vec2f) -> vec4f {
  let q = clamp(p - 0.5, vec2f(0.0), vec2f(L.size - 1u));
  let a = vec2u(q);
  let b = min(a + 1u, L.size - 1u);
  let t = q - vec2f(a);
  return mix(mix(unpack4(image[a.y * L.size.x + a.x]), unpack4(image[a.y * L.size.x + b.x]), t.x), mix(unpack4(image[b.y * L.size.x + a.x]), unpack4(image[b.y * L.size.x + b.x]), t.x), t.y);
}
/// Una mota de grano entre −1 y 1, casi siempre cerca de 0
fn speck(p: vec2i) -> f32 { return chance(p, L.seed) + chance(p, L.seed ^ 0x5bd1e995u) - 1.0; }
/// Lo último: la lente y la película
@compute @workgroup_size(8, 8)
fn press(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.size.x || id.y >= L.size.y) { return; }
  let i = id.y * L.size.x + id.x;
  let off = (placeOf(id.xy) - 0.5) * L.whole;
  let r2 = dot(off, off) / dot(L.whole * 0.5, L.whole * 0.5);
  var c = unpack4(image[i]);
  if (L.split > 0.0) {
    let push0 = off / max(length(off), 1e-6) * r2 * L.split;
    let here = vec2f(id.xy) + 0.5;
    c.x = sampled(here - push0).x;
    c.z = sampled(here + push0).z;
  }
  var v = c.rgb;
  if (L.vignette > 0.0) { v *= pow(max(0.0, 1.0 - L.vignette * r2 * (0.4 + 0.6 * r2)), 1.0 / 2.2); }
  let at = vec2i(vec2f(id.xy) + L.corner);
  if (L.grain > 0.0) {
    // El grano mide lo mismo en la imagen sea cual sea su tamaño, y se nota menos en lo muy claro y en lo muy oscuro
    let g = vec2f(at) / max(1.0, L.px);
    let a = vec2i(floor(g));
    let t = g - floor(g);
    var n = mix(mix(speck(a), speck(a + vec2i(1, 0)), t.x), mix(speck(a + vec2i(0, 1)), speck(a + 1), t.x), t.y);
    n = 0.7 * n + 0.15 * (speck(a - vec2i(1, 0)) + speck(a - vec2i(0, 1)));
    let l = lum(v);
    v += n * 0.12 * L.grain * (0.3 + 0.7 * smoothstep(0.0, 0.25, l) * (1.0 - smoothstep(0.6, 1.0, l)));
  }
  // Tramado: sin él, un degradado suave sale a franjas
  let d = at & vec2i(127);
  let dither = vec3f(chance(d, 1u) + chance(d, 2u), chance(d, 3u) + chance(d, 4u), chance(d, 5u) + chance(d, 6u)) - 1.0;
  let q = vec3u(clamp(floor(255.0 * v + 0.5 * dither + 0.5), vec3f(0.0), vec3f(255.0)));
  pixels[i] = q.x | (q.y << 8u) | (q.z << 16u) | (select(255u, u32(round(255.0 * saturate(c.a))), (L.flags & F_CLEAR) != 0u) << 24u);
}
