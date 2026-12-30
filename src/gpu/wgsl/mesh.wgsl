// La geometría para las unidades de trazado de la tarjeta (src/gpu/rays.ts): vértices sin repetir y, por triángulo, cuáles son los suyos. Las mismas
// funciones que soup.wgsl. Lo que se mueve entero está sin colocar, como todo; lo que se deforma, ya en el mundo, donde esté en este instante.

/// Por triángulo: ranura << 16 | no opaco << 24, y su número en su malla
@group(0) @binding(3) var<storage, read> marks: array<vec2u>;
/// Por vértice: sitio y normal, en octaedro
@group(0) @binding(4) var<storage, read> verts: array<vec4f>;
/// Por triángulo: sus tres vértices
@group(0) @binding(17) var<storage, read> corners: array<u32>;
/// Los vértices en reposo de lo que se ve en otro sitio que donde se calculan sus texturas
@group(0) @binding(20) var<storage, read> rests: array<vec4f>;

/// Un vértice. Los de lo que se deforma están varias veces, una por instante de la tanda
fn vertAt(v: u32) -> vec4f { return verts[v + select(0u, MOMENT * MOMENTS.each, v - MOMENTS.soft < MOMENTS.each)]; }
fn triAt(i: u32) -> mat3x3f {
  let a = vertAt(corners[i * 3u]).xyz;
  return mat3x3f(a, vertAt(corners[i * 3u + 1u]).xyz - a, vertAt(corners[i * 3u + 2u]).xyz - a);
}
fn normalOf(v: u32) -> vec3f { return octDecode(bitcast<u32>(vertAt(v).w)); }
fn normalsAt(i: u32) -> mat3x3f { return mat3x3f(normalOf(corners[i * 3u]), normalOf(corners[i * 3u + 1u]), normalOf(corners[i * 3u + 2u])); }
fn markAt(i: u32) -> u32 { return marks[i].x; }
fn numberAt(i: u32) -> u32 { return marks[i].y; }
/// En un vídeo, ¿son los triángulos de esta copia los mismos que en el fotograma de antes? Un líquido tiene otros en cada uno
fn lasts(copy: u32) -> bool { return copy == NONE || nodes[S.copies + copy * 6u + 3u].w != 0.0; }

// Objeto: 35 dónde empiezan sus vértices en `verts` · 37 su primer triángulo · 38 si alguno de sus materiales lleva los cantos ya sumados. Y en reposo: 34 dónde empiezan
// sus vértices en `rests` (+ 1; 0 = no hace falta) · 36 dónde están, en `data`, sus matrices de la malla al dibujo: 3 filas de 4 y, para las normales, 3 de 3
fn restAt(O: u32, i: u32) -> vec3u {
  let k = select(1u, 2u, data[O + 39u] != 0u);
  return vec3u(corners[i * 3u], corners[i * 3u + k], corners[i * 3u + 3u - k]) - data[O + 35u] + data[O + 34u] - 1u;
}
fn restPoint(O: u32, r: vec3u, w: vec3f) -> vec3f { return mulRows4(data[O + 36u], w.x * rests[r.x].xyz + w.y * rests[r.y].xyz + w.z * rests[r.z].xyz); }
fn restNormal(O: u32, r: vec3u, w: vec3f) -> vec3f {
  return mulRows3(data[O + 36u] + 12u, w.x * octDecode(bitcast<u32>(rests[r.x].w)) + w.y * octDecode(bitcast<u32>(rests[r.y].w)) + w.z * octDecode(bitcast<u32>(rests[r.z].w)));
}
fn restSide(O: u32, a: u32, b: u32) -> vec3f {
  let m = data[O + 36u];
  let d = rests[b].xyz - rests[a].xyz;
  return vec3f(dot(F3(m), d), dot(F3(m + 4u), d), dot(F3(m + 8u), d));
}

// ---- los cantos ya sumados en una rejilla de puntos de cada triángulo (ver src/gpu/wear.ts)

/// Por punto: cantos y huecos (los dos números de edgeSum), en 2 × 16 bits
@group(0) @binding(21) var<storage, read> baked: array<u32>;
/// Puntos de un triángulo con cada lado en `parts` partes
fn gridSize(parts: u32) -> u32 { return (parts + 1u) * (parts + 2u) / 2u; }
/// El triángulo en el que se mira la textura: cuál es de su malla; el punto, en el espacio del dibujo; lo que pesan ahí la segunda esquina y la
/// tercera, y cuánto crece ese peso hacia cada lado
struct Patch { tri: u32, p: vec3f, at: vec2f, du: vec3f, dv: vec3f, swap: bool }
var<private> PATCH: Patch;
/// `a` y `b`: las aristas del triángulo que salen de su primera esquina, en el espacio del dibujo
fn patchAt(O: u32, i: u32, w: vec3f, a: vec3f, b: vec3f) {
  if (data[O + 38u] == 0u) { return; }
  PATCH.tri = i - data[O + 37u];
  PATCH.p = G0;
  PATCH.at = w.yz;
  // Reflejado, la segunda y la tercera están cambiadas
  PATCH.swap = data[O + 39u] != 0u;
  let aa = dot(a, a);
  let ab = dot(a, b);
  let bb = dot(b, b);
  let det = aa * bb - ab * ab;
  let s = select(0.0, 1.0 / det, det > 1e-30);
  PATCH.du = (bb * a - ab * b) * s;
  PATCH.dv = (aa * b - ab * a) * s;
}
fn gridAt(base: u32, parts: u32, a: u32, b: u32) -> vec2f { return unpack2x16float(baked[base + b * (parts + 1u) - b * (b - 1u) / 2u + a]); }
/// Lo que suman las aristas de alrededor en el punto en curso (G0), que puede estar algo a un lado. `grid`: dónde empieza la rejilla de la malla
fn edgesHere(grid: u32, parts: u32) -> vec2f {
  let d = G0 - PATCH.p;
  var q = PATCH.at + vec2f(dot(d, PATCH.du), dot(d, PATCH.dv));
  if (PATCH.swap) { q = q.yx; }
  q *= f32(parts);
  let base = grid + PATCH.tri * gridSize(parts);
  let b = u32(clamp(floor(q.y), 0.0, f32(parts - 1u)));
  let a = u32(clamp(floor(q.x), 0.0, f32(parts - 1u - b)));
  // Dentro de su cuadro, una mitad u otra; en el último de cada fila solo hay una
  let f = clamp(q - vec2f(f32(a), f32(b)), vec2f(-1.0), vec2f(2.0));
  let right = gridAt(base, parts, a + 1u, b);
  let up = gridAt(base, parts, a, b + 1u);
  if (f.x + f.y <= 1.0 || a + b + 1u >= parts) {
    let o = gridAt(base, parts, a, b);
    return max(o + f.x * (right - o) + f.y * (up - o), vec2f(0.0));
  }
  let o = gridAt(base, parts, a + 1u, b + 1u);
  return max(o + (1.0 - f.x) * (up - o) + (1.0 - f.y) * (right - o), vec2f(0.0));
}
