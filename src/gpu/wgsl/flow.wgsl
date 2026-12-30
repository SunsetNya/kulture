// A dónde va cada punto de la imagen de un fotograma al siguiente (temporal.ts). El trazador apunta en qué triángulo dio la primera muestra de cada
// píxel, y dónde de él. Aquí se mira dónde estaba ese punto a mitad de la foto y, cuando llega la geometría del fotograma siguiente, dónde está:
// la diferencia, en píxeles, es su movimiento. No hace falta guardar la geometría de antes.

struct Flow {
  // Dónde empieza en `hist` lo del fotograma, cuánto mide la imagen y dónde empieza en la película lo que ha tocado cada píxel
  hist: u32, width: u32, height: u32, hits: u32,
  // Para el entorno que se ve detrás: dónde se escribe, y el disco del sol del cielo (con el coseno de su radio; 2 = no hay)
  sky: u32, soft: f32, pad0: u32, pad1: u32,
  sunDir: vec3f, sunCos: f32, sunLight: vec3f, pad2: f32,
}
/// Ver HIST en temporal.wgsl. Aquí solo se tocan las palabras 4 a 6
@group(0) @binding(9) var<storage, read_write> hist: array<u32>;
@group(0) @binding(10) var<uniform> W: Flow;

/// Movimiento de lo que no se sabe a dónde va
const LOST = 1e4;

/// El punto que tocó un píxel, a mitad de la foto. w = 0: no tocó nada
fn pointOf(i: u32) -> vec4f {
  let at = W.hits + i * TOUCH_STRIDE;
  let tri = film[at];
  if (tri < 0.0) { return vec4f(0.0); }
  let uv = u32(film[at + 1u]);
  let c = u32(film[at + 2u]) >> 1u;
  TIME = 0.5;
  let copy = select(c - 1u, NONE, c == 0u);
  let T = placedTri(u32(tri), copy);
  var k = vec2f(f32(uv >> 12u), f32(uv & 4095u)) / 4095.0;
  // De una copia reflejada, placedTri da las dos aristas cambiadas
  if (copy != NONE && (bitcast<u32>(nodes[S.copies + copy * COPY_SIZE + 5u].w) & 1u) != 0u) { k = k.yx; }
  return vec4f(T[0] + k.x * T[1] + k.y * T[2], 1.0);
}
/// En qué píxel cae un punto del mundo (los centros, en números enteros), visto con el ojo del píxel `me`. z: a qué distancia está; negativa, detrás de la cámara
fn seenAt(p: vec3f, me: vec2u) -> vec3f {
  let c = glassOf(seatNow(TIME));
  let size = vec2f(f32(W.width), f32(W.height));
  let v = spotOf(c, p, sideOf(c, (vec2f(me) + 0.5) / size));
  return vec3f(v.xy * size - 0.5, v.z);
}
fn putFlow(at: u32, d: vec2f) { hist[at + 6u] = pack2x16float(select(vec2f(LOST), d, max(abs(d.x), abs(d.y)) < 8000.0)); }

/// Con la geometría de su fotograma: a qué distancia del centro del píxel queda el punto a mitad de la foto, y si lo que se ve está más allá (a
/// través de un vidrio o en un espejo)
@compute @workgroup_size(8, 8)
fn depart(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= W.width || id.y >= W.height) { return; }
  let i = id.y * W.width + id.x;
  let at = W.hist + i * 8u;
  let p = pointOf(i);
  if (p.w == 0.0) {
    putFlow(at, vec2f(LOST));
    return;
  }
  let q = seenAt(p.xyz, id.xy);
  putFlow(at, select(vec2f(LOST), q.xy - vec2f(id.xy), q.z > 0.0));
  let seen = bitcast<f32>(hist[at + 4u]);
  var more = select(0u, 2u, abs(seen - q.z) > 0.02 * q.z);
  if ((u32(film[W.hits + i * TOUCH_STRIDE + 2u]) & 1u) != 0u) { more |= 1u; }
  hist[at + 5u] |= more << 24u;
}
/// Con la del siguiente: cuánto se ha movido
@compute @workgroup_size(8, 8)
fn arrive(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= W.width || id.y >= W.height) { return; }
  let i = id.y * W.width + id.x;
  let at = W.hist + i * 8u;
  let from0 = unpack2x16float(hist[at + 6u]);
  let p = pointOf(i);
  let c = u32(film[W.hits + i * TOUCH_STRIDE + 2u]) >> 1u;
  if (p.w == 0.0 || from0.x >= LOST * 0.9 || !lasts(select(c - 1u, NONE, c == 0u))) {
    putFlow(at, vec2f(LOST));
    return;
  }
  let q = seenAt(p.xyz, id.xy);
  putFlow(at, select(vec2f(LOST), q.xy - vec2f(id.xy) - from0, q.z > 0.0));
}

/// El entorno que se ve por el centro de cada píxel, con el disco del sol (addEnvironment en src/render/post.ts). Aquí `hist` es la lista de fondos: dos
/// palabras por píxel
@compute @workgroup_size(8, 8)
fn behind(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= W.width || id.y >= W.height) { return; }
  let i = id.y * W.width + id.x;
  TIME = 0.5;
  let c = glassOf(seatNow(TIME));
  let g = (vec2f(id.xy) + 0.5) / vec2f(f32(W.width), f32(W.height));
  let d = lineOf(c, g, sideOf(c, g)).d;
  var e = skyFrom(c.eye, d);
  if (W.sunCos < 1.5) {
    let a = length(d - W.sunDir);
    let r = acos(W.sunCos);
    if (a < r + W.soft) { e += W.sunLight * min(1.0, (r + W.soft - a) / (2.0 * W.soft)); }
  }
  e = min(e, vec3f(6e4));
  hist[W.sky + i * 2u] = pack2x16float(e.xy);
  hist[W.sky + i * 2u + 1u] = pack2x16float(vec2f(e.z, 0.0));
}
