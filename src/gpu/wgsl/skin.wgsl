// Lo que se deforma, de los huesos a su sitio en cada instante de la tanda (src/gpu/rays.ts). Cada vértice va con hasta cuatro huesos; de cada hueso
// hay una matriz por momento del obturador, y entre dos momentos se va recto. Lo que sale son los vértices que lee mesh.wgsl y con los que la tarjeta
// levanta sus mallas.

struct Job {
  // Cuántos vértices, dónde empiezan en `rests` y `skins`, y dónde se dejan: los de cada instante, `each` más allá
  count: u32, skins: u32, to: u32, each: u32,
  // Filas de matriz que hay por momento, cuántos instantes y, si no se ve, el sitio que no es ninguno (0 = se ve). Y si está reflejado
  bones: u32, moments: u32, gone: u32, flip: u32,
  // Por instante: entre qué momentos cae (el primero y el segundo) y cuánto se ha pasado del primero
  spans: array<vec4f, 8>,
  // Dónde empiezan sus vértices en reposo al abrir el obturador y al cerrarlo (con un gesto, no son los mismos), y qué momento es el último
  first: u32, last: u32, end: u32,
  // Dónde empiezan las cuestas de sus pesos
  tilts: u32,
}
@group(0) @binding(0) var<uniform> J: Job;
@group(0) @binding(1) var<storage, read> rests: array<vec4f>;
/// Cuatro huesos y cuatro pesos, de 16 bits. El primer peso es lo que falta para 1: en su sitio va un 1 si alrededor del vértice los pesos cambian
@group(0) @binding(2) var<storage, read> skins: array<vec4u>;
@group(0) @binding(3) var<storage, read> bones: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> verts: array<vec4f>;
/// Cuánto cambian los pesos de los otros tres huesos alrededor del vértice (`tilt` en src/rig/slopes.ts, que cuenta para qué)
@group(0) @binding(5) var<storage, read> tilts: array<vec4u>;
/// Hacia dónde sube un peso: 3 × 10 bits
fn tiltOf(e: u32) -> vec3f { return vec3f(vec3i(extractBits(bitcast<i32>(e), 0u, 10u), extractBits(bitcast<i32>(e), 10u, 10u), extractBits(bitcast<i32>(e), 20u, 10u))) / 511.0; }

struct Put { p: vec3f, n: vec3f }
fn put(i: u32, moment: u32) -> Put {
  let v0 = rests[J.first + i];
  var q = v0.xyz;
  var n = octDecode(bitcast<u32>(v0.w));
  // Un gesto va recto de una forma a la otra
  if (J.last != J.first && moment != 0u) {
    let v1 = rests[J.last + i];
    let t = f32(moment) / f32(J.end);
    q = mix(q, v1.xyz, t);
    n = normalize(mix(n, octDecode(bitcast<u32>(v1.w)), t));
  }
  let s = skins[J.skins + i];
  let id = vec4u(s.x & 0xffffu, s.x >> 16u, s.y & 0xffffu, s.y >> 16u);
  var w = vec4f(unpack2x16unorm(s.z), unpack2x16unorm(s.w));
  // Los pesos llegan redondeados: el primero, que es el mayor, se queda con lo que falte
  w.x = 1.0 - w.y - w.z - w.w;
  let from0 = moment * J.bones;
  var a = vec4f(0.0);
  var b = vec4f(0.0);
  var c = vec4f(0.0);
  for (var k = 0u; k < 4u; k++) {
    if (w[k] <= 0.0) { continue; }
    let o = from0 + id[k] * 3u;
    a += w[k] * bones[o];
    b += w[k] * bones[o + 1u];
    c += w[k] * bones[o + 2u];
  }
  let p = vec4f(q, 1.0);
  // Dos pasos por la superficie, a dónde van a parar, y la que corta a los dos
  let k0 = select(0.0, 1.0 / (1.0 + n.z), n.z > -0.99999);
  let t1 = select(vec3f(0.0, -1.0, 0.0), vec3f(1.0 - n.x * n.x * k0, -n.x * n.y * k0, -n.x), k0 > 0.0);
  let t2 = cross(n, t1);
  var u = vec3f(dot(a.xyz, t1), dot(b.xyz, t1), dot(c.xyz, t1));
  var v = vec3f(dot(a.xyz, t2), dot(b.xyz, t2), dot(c.xyz, t2));
  if ((s.z & 1u) != 0u) {
    let e = tilts[J.tilts + i];
    let o0 = from0 + id.x * 3u;
    for (var k = 1u; k < 4u; k++) {
      if (e[k] == 0u) { continue; }
      let o = from0 + id[k] * 3u;
      // Lo que separan al vértice este hueso y el primero
      let d = vec3f(dot(bones[o] - bones[o0], p), dot(bones[o + 1u] - bones[o0 + 1u], p), dot(bones[o + 2u] - bones[o0 + 2u], p)) * bitcast<f32>(e.x);
      let g = tiltOf(e[k]);
      u += d * dot(g, t1);
      v += d * dot(g, t2);
    }
  }
  var m = cross(u, v) * select(1.0, -1.0, J.flip != 0u);
  if (!(dot(m, m) > 0.0)) { m = n; }
  return Put(vec3f(dot(a, p), dot(b, p), dot(c, p)), normalize(m));
}
@compute @workgroup_size(64)
fn skin(@builtin(workgroup_id) g: vec3u, @builtin(num_workgroups) wide: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = (g.y * wide.x + g.x) * 64u + li;
  if (i >= J.count) { return; }
  let k = g.z;
  if (J.gone != 0u) {
    verts[J.to + k * J.each + i] = vec4f(bitcast<f32>(J.gone));
    return;
  }
  let span = J.spans[k];
  let a = put(i, u32(span.x));
  var p = a.p;
  var n = a.n;
  if (span.z > 0.0) {
    let b = put(i, u32(span.y));
    p = mix(p, b.p, span.z);
    n = normalize(mix(n, b.n, span.z));
  }
  verts[J.to + k * J.each + i] = vec4f(p, bitcast<f32>(octEncode(n)));
}
