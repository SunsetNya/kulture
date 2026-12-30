// ¿Qué puntos están ya limpios? De los que no, se hace una lista y solo a ellos se les siguen echando muestras. Gemelo de src/render/clean.ts, que explica las
// cuentas. La película va siempre como si todos llevaran las mismas: a los que ya no reciben más, lo sumado se les estira.

struct Clean {
  width: u32, height: u32,
  /// Dónde está, detrás de la película, la lista; y el estado de cada punto (0, sigue; si no, con cuántas muestras se dejó)
  list: u32, state: u32,
  /// Muestras que llevan todos, de cuántas en cuántas salen del mismo punto, lo que se deja pasar y por cuánto va la luz
  samples: f32, split: f32, noise: f32, gain: f32,
  /// Por cuánto se estira; y si hay algo que recoge sombras (1) o cáusticas (2), o partes detrás
  stretch: f32, floor: u32, parts: u32, last: u32,
  /// Dónde está lo que se ve del fondo (SEEN_STRIDE en path.wgsl); 0, no lo hay
  seen: u32,
  /// Lo que hay detrás, a ojo (−1, no se sabe), y cuánto más se nota lo que baila lo que tapa un punto que su luz
  back: f32, veil: f32, edge: f32,
}
@group(0) @binding(0) var<uniform> C: Clean;
@group(0) @binding(1) var<storage, read_write> film: array<f32>;
/// 0, cuántos siguen; de 1 en adelante, cuántos puntos hay con cada luz (`meter`)
@group(0) @binding(2) var<storage, read_write> tally: array<atomic<u32>, 769>;

const FILM_STRIDE = 25u;
const PASS_STRIDE = 78u;
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn slopeAt(x: f32) -> f32 { let v = max(x, 0.0) + 0.01; return 0.5 / (sqrt(v) * pow(1.0 + v, 1.5)); }
fn near(p: vec2i, d: vec2i) -> u32 {
  let q = clamp(p + d, vec2i(0), vec2i(i32(C.width), i32(C.height)) - 1);
  return u32(q.y) * C.width + u32(q.x);
}
/// La luz de un punto, y lo que baila la media de sus muestras (al cuadrado)
fn lightAt(i: u32) -> vec2f {
  let o = i * FILM_STRIDE;
  let l = lum(vec3f(film[o] + film[o + 3u], film[o + 1u] + film[o + 4u], film[o + 2u] + film[o + 5u])) / C.samples;
  return vec2f(l, max(0.0, film[o + 13u] / C.samples - l * l) / C.samples);
}
/// Qué parte de su luz le queda a lo que recoge sombras; −1 si ahí no se ve
fn leftAt(i: u32) -> f32 {
  let o = i * FILM_STRIDE;
  let open = film[o + 18u] + film[o + 19u] + film[o + 20u];
  if (!(open > 1e-9)) { return -1.0; }
  return min((film[o + 15u] + film[o + 16u] + film[o + 17u]) / open, 4.0);
}
/// Contra el fondo, lo que falla lo que tapa el punto (`veiled` en src/render/clean.ts). `around`: a · (1 − a), de media alrededor
fn veiled(i: u32, soft: bool, around: f32) -> f32 {
  let a = film[i * FILM_STRIDE + 14u] / C.samples;
  let open = max(a * (1.0 - a), select(0.0, around, soft));
  if (!(open > 0.0)) { return 0.0; }
  let d = select(0.0, lightAt(i).x / max(a, 1e-9) * C.gain, a > 0.0);
  return 0.68 * sqrt(open) * pow(C.samples / C.split, select(-0.8, -0.665, soft)) * C.veil * select(abs(C.back - 0.5 * sqrt(d / (1.0 + d))), 0.6, C.back < 0.0);
}
fn errorAt(p: vec2i) -> f32 {
  var l = 0.0;
  var v = 0.0;
  var low = 1e30;
  var high = 0.0;
  var half = 0u;
  var open = 0.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let i = near(p, vec2i(x, y));
      let q = lightAt(i);
      l += q.x / 25.0;
      v += q.y / 25.0;
      let a = film[i * FILM_STRIDE + 14u] / C.samples;
      if (a > 0.0 && a < 1.0) {
        half++;
        open += a * (1.0 - a) / 25.0;
      }
      if (max(abs(x), abs(y)) < 2) {
        let d = q.x * C.gain;
        let s = sqrt(d / (1.0 + d));
        low = min(low, s);
        high = max(high, s);
      }
    }
  }
  // Lo que baila, a ojo; y en un canto, lo que falta por repartir entre los dos lados, que no depende de la luz sino de cuántos sitios del punto se han mirado
  var e = sqrt(v) * C.gain * slopeAt(l * C.gain);
  e = max(e, 0.4 * (high - low) * C.split / C.samples * C.edge);
  e = max(e, veiled(near(p, vec2i(0)), half >= 8u, open));
  // Con cáusticas, también de lejos: a un trozo sin chispazos aún, quieto y oscuro, le faltan (FAR en src/render/clean.ts)
  if ((C.floor & 2u) != 0u) {
    var l2 = 0.0;
    var v2 = 0.0;
    for (var y = -4; y <= 4; y++) {
      for (var x = -4; x <= 4; x++) {
        let q = lightAt(near(p, vec2i(x, y) * 4));
        l2 += q.x / 81.0;
        v2 += q.y / 81.0;
      }
    }
    e = max(e, sqrt(v2) * C.gain * slopeAt(l2 * C.gain));
  }
  if ((C.floor & 1u) != 0u) {
    var s = 0.0;
    var n = 0.0;
    for (var y = -2; y <= 2; y++) {
      for (var x = -2; x <= 2; x++) {
        let a = leftAt(near(p, vec2i(x, y)));
        let b = leftAt(near(p, vec2i(x + 1, y)));
        if (a >= 0.0 && b >= 0.0) { s += (a - b) * (a - b); n += 1.0; }
      }
    }
    if (n > 0.0) { e = max(e, 0.35 * sqrt(0.5 * s / n)); }
  }
  return e;
}

@compute @workgroup_size(8, 8)
fn judge(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  if (film[C.state + i] != 0.0) { return; }
  if (errorAt(vec2i(id.xy)) < C.noise) { return; }
  film[C.list + atomicAdd(&tally[0], 1u)] = f32(i);
}
/// Los que no están en la lista se dan por acabados. Va aparte: mientras se mira, nadie cambia lo que miran los de al lado
@compute @workgroup_size(8, 8)
fn retire(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  if (film[C.state + i] == 0.0) { film[C.state + i] = C.samples; }
}
@compute @workgroup_size(64)
fn recall(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x + id.y * 65535u * 64u;
  if (n < C.last) { film[C.state + u32(film[C.list + n])] = 0.0; }
}
fn times(o: u32, n: u32) { for (var k = o; k < o + n; k++) { film[k] *= C.stretch; } }
/// A los acabados, lo sumado se les estira a las muestras que llevan ya los demás
@compute @workgroup_size(8, 8)
fn stretch(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  if (film[C.state + i] == 0.0) { return; }
  let o = i * FILM_STRIDE;
  times(o, 21u);
  times(o + 22u, 3u);
  if (C.parts > 1u) {
    // Por luces: cuántos números son, y todos son sumas
    times(C.width * C.height * FILM_STRIDE + i * C.parts, C.parts);
  } else if (C.parts != 0u) {
    let p = C.width * C.height * FILM_STRIDE + i * PASS_STRIDE;
    // Menos lo que no son sumas: qué se toca, y de quién es cada recorte
    times(p, 44u);
    for (var k = 49u; k < 72u; k += 2u) { film[p + k] *= C.stretch; }
    times(p + 72u, 3u);
  }
  if (C.seen != 0u) { times(C.seen + i * 4u, 4u); }
}
/// Para saber a qué exposición se va a ver: cuántos puntos hay con cada luz, sin contar de qué color son (`autoExposure` en src/render/post.ts)
@compute @workgroup_size(8, 8)
fn meter(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let o = (id.y * C.width + id.x) * FILM_STRIDE;
  let a = film[o + 14u];
  if (a <= 0.5 * C.samples) { return; }
  let l = lum(vec3f(film[o] + film[o + 3u], film[o + 1u] + film[o + 4u], film[o + 2u] + film[o + 5u])) / a;
  let al = lum(vec3f(film[o + 6u], film[o + 7u], film[o + 8u])) / a;
  if (!(l > 0.0) || !(al > 1e-4)) { return; }
  atomicAdd(&tally[1u + u32(clamp((log2(l / al + 1e-6) + 24.0) * 16.0, 0.0, 767.0))], 1u);
}
