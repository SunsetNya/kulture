// Lo que pone cada grupo de luces en cada punto, de manera que juntos den la imagen: ver src/gpu/lamps.ts.

struct Share {
  /// Puntos, grupos, muestras, y si los grupos y la imagen llegan ya limpios
  n: u32, count: u32, samples: f32, lit: u32,
}
@group(0) @binding(0) var<uniform> C: Share;
@group(0) @binding(1) var<storage, read> film: array<f32>;
@group(0) @binding(2) var<storage, read> clean: array<f32>;
@group(0) @binding(3) var<storage, read> light: array<f32>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;
const FILM_STRIDE = 25u;

@compute @workgroup_size(64)
fn share(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x + id.y * 65535u * 64u;
  if (i >= C.n) { return; }
  for (var c = 0u; c < 3u; c++) {
    let raw = C.n * FILM_STRIDE + i * C.count * 3u + c;
    var sum = 0.0;
    var most = 0u;
    var best = 0.0;
    for (var g = 0u; g < C.count; g++) {
      let own = film[raw + g * 3u] / C.samples;
      let v = select(own, clean[(g * C.n + i) * 3u + c], C.lit != 0u);
      out[(g * C.n + i) * 3u + c] = max(v, 0.0);
      sum += out[(g * C.n + i) * 3u + c];
      if (own > best) { best = own; most = g; }
    }
    if (C.lit == 0u) { continue; }
    let all = light[i * 3u + c];
    if (sum > 1e-9) { for (var g = 0u; g < C.count; g++) { out[(g * C.n + i) * 3u + c] *= all / sum; } }
    else { out[(most * C.n + i) * 3u + c] = all; }
  }
}
