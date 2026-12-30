// De las sumas por partes a los pases, en la propia tarjeta. Las cuentas son las de `settleParts` en src/render/settle.ts, una por una.

struct Settle {
  width: u32, height: u32, samples: f32,
  /// Si la luz de la imagen ya está limpia, en `light`; y qué partes de ella lo están, un bit por cada una, seguidas en `clean`
  lit: u32, cleaned: u32, objects: u32, pad0: u32, pad1: u32,
}
@group(0) @binding(0) var<uniform> C: Settle;
@group(0) @binding(1) var<storage, read_write> film: array<f32>;
@group(0) @binding(2) var<storage, read> light: array<f32>;
@group(0) @binding(3) var<storage, read> clean: array<f32>;
/// Los nombres, ya en número: los de los objetos y detrás los de los materiales
@group(0) @binding(4) var<storage, read> names: array<u32>;
/// Cuánta luz lleva cada cosa, por grupos de 8 × 8: mate, reflejo, transmisión, aire y lo que brilla
@group(0) @binding(5) var<storage, read_write> sums: array<f32>;

const FILM_STRIDE = 25u;
const PASS_STRIDE = 78u;
var<workgroup> some: array<atomic<u32>, 1>;
var<workgroup> parts: array<vec4f, 64>;
var<workgroup> glow: array<f32, 64>;

fn partsAt(i: u32) -> u32 { return C.width * C.height * FILM_STRIDE + i * PASS_STRIDE; }
/// ¿Hay algo en cada una de las ocho partes de la luz? Un número por grupo, con un bit por parte
@compute @workgroup_size(8, 8)
fn scan(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) l: u32) {
  // La memoria de un grupo llega con lo que dejó el anterior: quien la prepara no la limpia
  if (l == 0u) { atomicStore(&some[0], 0u); }
  workgroupBarrier();
  if (id.x < C.width && id.y < C.height) {
    let o = partsAt(id.y * C.width + id.x);
    var bits = 0u;
    for (var k = 0u; k < 8u; k++) { if (film[o + k * 3u] + film[o + k * 3u + 1u] + film[o + k * 3u + 2u] > 0.0) { bits |= 1u << k; } }
    if (bits != 0u) { atomicOr(&some[0], bits); }
  }
  workgroupBarrier();
  if (l == 0u) { sums[g.y * ((C.width + 7u) / 8u) + g.x] = f32(atomicLoad(&some[0])); }
}

fn settleOne(i: u32) -> array<f32, 5> {
  var total = array<f32, 5>();
  let o = partsAt(i);
  let f = i * FILM_STRIDE;
  let S = C.samples;
  for (var c = 0u; c < 3u; c++) {
    var emit = film[o + 24u + c] / S;
    let all = select((film[f + c] + film[f + 3u + c]) / S, light[i * 3u + c], C.lit != 0u);
    var rest = 0.0;
    if (all - emit > all * 2e-6) { rest = all - emit; }
    if (all < emit) { emit = max(all, 0.0); }
    film[o + 24u + c] = emit;
    var v = array<f32, 8>();
    var sum = 0.0;
    var at = 0u;
    for (var k = 0u; k < 8u; k++) {
      var x = film[o + k * 3u + c] / S;
      if ((C.cleaned & (1u << k)) != 0u) {
        x = clean[at * C.width * C.height * 3u + i * 3u + c];
        at++;
      }
      v[k] = max(x, 0.0);
      sum += v[k];
    }
    var q = 0.0;
    if (sum > 1e-9) { q = rest / sum; }
    for (var k = 0u; k < 8u; k++) { v[k] *= q; }
    if (q == 0.0) { v[6] = rest; }
    let w = select(select(0.0722, 0.7152, c == 1u), 0.2126, c == 0u);
    for (var k = 0u; k < 3u; k++) {
      let color = film[o + 27u + k * 3u + c] / S;
      let lit = v[k * 2u] + v[k * 2u + 1u];
      var tint = 0.0;
      if (color > lit * 1e-3) { tint = color; } else if (color > 0.0) { tint = lit * 1e-3; } else if (lit > 1e-5 * all + 1e-7) { tint = 1.0; }
      film[o + 27u + k * 3u + c] = tint;
      if (tint == 0.0) { v[k * 2u] = 0.0; v[k * 2u + 1u] = 0.0; } else if (lit > 0.0) { v[k * 2u] /= tint; v[k * 2u + 1u] /= tint; }
      total[k] += lit * w;
    }
    for (var k = 0u; k < 8u; k++) { film[o + k * 3u + c] = v[k]; }
    total[3] += (v[6] + v[7]) * w;
    total[4] += emit * w;
    let open = film[o + 36u + c];
    film[o + 36u + c] = select(1.0, min(1.0, film[o + 39u + c] / open), open > 1e-9);
    film[o + 72u + c] /= S;
  }
  film[o + 42u] /= S;
  for (var list = 0u; list < 2u; list++) {
    let a = o + 48u + list * 12u;
    // De más a menos, por inserción
    for (var k = 1u; k < 6u; k++) {
      let id = film[a + k * 2u];
      let many = film[a + k * 2u + 1u];
      var j = k;
      for (; j > 0u && film[a + j * 2u - 1u] < many; j--) {
        film[a + j * 2u] = film[a + j * 2u - 2u];
        film[a + j * 2u + 1u] = film[a + j * 2u - 1u];
      }
      film[a + j * 2u] = id;
      film[a + j * 2u + 1u] = many;
    }
    for (var k = 0u; k < 6u; k++) {
      let id = u32(film[a + k * 2u]);
      if (id != 0u) { film[a + k * 2u] = bitcast<f32>(names[id + list * C.objects]); }
      film[a + k * 2u + 1u] /= S;
    }
  }
  return total;
}
@compute @workgroup_size(8, 8)
fn settle(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) l: u32) {
  if (id.x < C.width && id.y < C.height) {
    let t = settleOne(id.y * C.width + id.x);
    parts[l] = vec4f(t[0], t[1], t[2], t[3]);
    glow[l] = t[4];
  } else {
    parts[l] = vec4f(0.0);
    glow[l] = 0.0;
  }
  workgroupBarrier();
  if (l == 0u) {
    var a = vec4f(0.0);
    var e = 0.0;
    for (var k = 0u; k < 64u; k++) { a += parts[k]; e += glow[k]; }
    let o = (g.y * ((C.width + 7u) / 8u) + g.x) * 5u;
    sums[o] = a.x;
    sums[o + 1u] = a.y;
    sums[o + 2u] = a.z;
    sums[o + 3u] = a.w;
    sums[o + 4u] = e;
  }
}
