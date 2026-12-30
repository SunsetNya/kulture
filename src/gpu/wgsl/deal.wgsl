// La película, repartida: en la tarjeta van juntos los números de cada punto, y en la memoria, cada cosa por su lado. Separarlas aquí y traer solo las que hacen falta
// cuesta diez veces menos que traerlas todas y separarlas allí.

struct Deal {
  /// Puntos, los números de cada uno en la película, y cuántos se traen
  n: u32, stride: u32, count: u32, pad: u32,
  /// Grupos: de qué número empieza, cuántos seguidos (1 o 3) y dónde van
  groups: array<vec4u, 12>,
}
@group(0) @binding(0) var<uniform> C: Deal;
@group(0) @binding(1) var<storage, read> film: array<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(64)
fn deal(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x + id.y * 65535u * 64u;
  if (i >= C.n) { return; }
  for (var g = 0u; g < C.count; g++) {
    let q = C.groups[g];
    for (var c = 0u; c < q.y; c++) { out[q.z + i * q.y + c] = film[i * C.stride + q.x + c]; }
  }
}
