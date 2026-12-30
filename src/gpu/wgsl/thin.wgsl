// De la película, solo lo que hace falta para revelar una imagen ya limpia: cuánto tapa cada punto y a qué distancia está.

struct Thin { width: u32, height: u32, stride: u32, pad: u32 }
@group(0) @binding(0) var<uniform> T: Thin;
@group(0) @binding(1) var<storage, read> film: array<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(8, 8)
fn thin(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.width || id.y >= T.height) { return; }
  let i = id.y * T.width + id.x;
  out[i * 2u] = film[i * T.stride + 14u];
  out[i * 2u + 1u] = film[i * T.stride + 12u];
}
