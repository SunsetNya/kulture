// Lo que arrastra el viento a ras de suelo, sobre un fotograma de vídeo ya limpio: el gemelo de src/render/drift.ts, con sus números y sus porqués.
// Va detrás de flow.wgsl. `hist` es aquí la lista de fondos, y lo del viento va detrás de todos ellos: dos palabras por píxel.

const DRIFT = 26u;
const DRIFT_CELL = 3u;

/// La rejilla del suelo en un punto, entre las cuatro casillas de alrededor: por qué altura va la capa, cuánta queda y dónde empieza a darle el sol
fn driftGround(a: u32, p: vec2f) -> vec3f {
  let n = vec2f(F(a + 3u), F(a + 4u));
  let q = clamp((p - vec2f(F(a), F(a + 1u))) * F(a + 2u), vec2f(0.0), n - 1.001);
  let c = floor(q);
  let k = q - c;
  let o = a + DRIFT + (u32(c.y) * u32(n.x) + u32(c.x)) * DRIFT_CELL;
  let up = o + u32(n.x) * DRIFT_CELL;
  return mix(mix(F3(o), F3(o + DRIFT_CELL), k.x), mix(F3(up), F3(up + DRIFT_CELL), k.x), k.y);
}
fn strands(w: u32, p: vec2f, u: f32) -> f32 {
  let L = F(w + 11u);
  let t = F(w + 8u);
  let seed = u32(F(w + 13u));
  let dir = vec2f(F(w + 5u), F(w + 6u));
  let gone = F(w + 7u);
  let a = dot(p, dir) - gone;
  let b0 = p.y * dir.x - p.x * dir.y;
  let bar = F(w + 12u);
  let gust = smoothstep(bar, bar + 0.35, noise3(vec3f(a / (8.0 * L), b0 / (3.2 * L), t * 0.45), seed));
  if (gust <= 0.0) { return 0.0; }
  let b = b0 + 0.4 * L * noise3(vec3f(a / (2.0 * L), b0 / (1.8 * L), t * 0.8), seed + 7u);
  let n = 0.64 * noise3(vec3f(a / L, b / (0.24 * L), u / (0.6 * L) + t * 3.8), seed + 13u)
    + 0.36 * noise3(vec3f((a - 0.12 * gone) / (0.45 * L), b / (0.12 * L), u / (0.3 * L) + t * 6.5), seed + 29u);
  return gust * smoothstep(0.0, 0.42, n);
}
/// Cuánto tapa la que se cruza un rayo, y qué parte está al sol
fn driftAlong(a: u32, ro: vec3f, d: vec3f, t: f32) -> vec2f {
  let h = F(a + 9u);
  let reach = F(a + 14u);
  let end = min(t, reach);
  let lo = vec2f(F(a), F(a + 1u));
  let hi = lo + (vec2f(F(a + 3u), F(a + 4u)) - 1.0) / F(a + 2u);
  let fall = abs(d.z) + 1.2;
  var s = 0.15;
  var left = 1.0;
  var lit = 0.0;
  let top = F(a + 15u);
  if (ro.z + d.z * s > top) { s = select(end, (top - ro.z) / d.z, d.z < 0.0); }
  for (var k = 0; k < 64 && s < end; k++) {
    let p = ro + d * s;
    let g = driftGround(a, p.xy);
    let u = p.z - g.x;
    let gap = abs(u) - 3.0 * h;
    if (gap > 0.0) { s += max(min(gap / fall, 0.35 + 0.12 * s), 0.5 * h); continue; }
    let step = min(end - s, h * (0.45 + 0.05 * s));
    if (all(p.xy >= lo) && all(p.xy <= hi) && g.y > 0.01) {
      let e = strands(a, ro.xy + d.xy * (s + step * 0.5), u + d.z * step * 0.5) * exp(-abs(u) / h) * g.y * (1.0 - smoothstep(0.6 * reach, reach, s));
      if (e > 0.0) {
        let c = left * (1.0 - exp(-F(a + 10u) * e * step));
        left -= c;
        lit += c * smoothstep(g.z - 0.2 * h, g.z + 1.6 * h, p.z);
      }
    }
    s += step;
  }
  return vec2f(1.0 - left, lit);
}

@compute @workgroup_size(8, 8)
fn drift(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= W.width || id.y >= W.height) { return; }
  let i = id.y * W.width + id.x;
  let a = data[S.env + 25u];
  TIME = 0.5;
  let c = seatNow(TIME);
  let q = vec2f(c.tanX * ((f32(id.x) + 0.5) / f32(W.width) * 2.0 - 1.0 + S.shift.x), c.tanY * (1.0 - (f32(id.y) + 0.5) / f32(W.height) * 2.0 + S.shift.y));
  var ro = c.eye;
  var d = c.fwd;
  if ((S.flags & F_ORTHO) != 0u) { ro += c.right * q.x + c.up * q.y; }
  else {
    let r = unbentBy(S.bend, q);
    d = normalize(c.fwd + c.right * r.x + c.up * r.y);
  }
  // En un vídeo la película guarda la distancia tal cual, no sumada
  let o = i * FILM_STRIDE;
  let got = driftAlong(a, ro, d, select(1e6, film[o + 12u], film[o + 14u] > 0.0));
  let sun = 0.6 + 0.256 / pow(1.36 - 1.2 * dot(d, F3(a + 22u)), 1.5);
  let light = min(F3(a + 16u) * got.x + F3(a + 19u) * (got.y * sun), vec3f(6e4));
  hist[W.sky + i * 2u] = pack2x16float(light.xy);
  hist[W.sky + i * 2u + 1u] = pack2x16float(vec2f(light.z, got.x));
}
