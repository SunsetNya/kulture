// Lo que se va a guardar de los pases, cada número en su hoja: la luz y los colores en mitades, y lo demás en reales. Trae mucho menos que los 78 números de cada
// punto, y quien lo escriba los encuentra seguidos.

struct Fold {
  /// Puntos, y lo que mide una hoja (par: las mitades van de dos en dos)
  n: u32, sheet: u32,
  halves: u32, reals: u32,
  /// Las primeras mitades son luz: van con la exposición
  lights: u32, gain: f32, base: u32, pad: u32,
}
@group(0) @binding(0) var<uniform> C: Fold;
@group(0) @binding(1) var<storage, read> film: array<f32>;
@group(0) @binding(2) var<storage, read> which: array<u32>;
@group(0) @binding(3) var<storage, read_write> out: array<u32>;
const PASS_STRIDE = 78u;

@compute @workgroup_size(64)
fn fold(@builtin(global_invocation_id) id: vec3u) {
  let i = 2u * (id.x + id.y * 65535u * 64u);
  if (i >= C.n) { return; }
  let a = C.base + i * PASS_STRIDE;
  let two = i + 1u < C.n;
  let b = select(a, a + PASS_STRIDE, two);
  for (var j = 0u; j < C.halves; j++) {
    let v = vec2f(film[a + which[j]], film[b + which[j]]) * select(1.0, C.gain, j < C.lights);
    out[(j * C.sheet + i) / 2u] = pack2x16float(clamp(v, vec2f(-65504.0), vec2f(65504.0)));
  }
  let past = C.halves * C.sheet / 2u;
  for (var j = 0u; j < C.reals; j++) {
    let k = which[C.halves + j];
    out[past + j * C.sheet + i] = bitcast<u32>(film[a + k]);
    out[past + j * C.sheet + i + 1u] = bitcast<u32>(film[b + k]);
  }
}
