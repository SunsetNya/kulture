// Entrada y salida del filtro neuronal: de la película a los nueve canales de la red y de vuelta a luz lineal.
// La curva PU reparte los valores de luz como los ve el ojo; la red se entrenó con ella.

struct Io {
  width: u32, height: u32,  // la imagen
  x0: u32, y0: u32,         // esquina de la tesela en la imagen
  w: u32, h: u32,           // tamaño de la tesela (múltiplo de 16)
  ox: u32, oy: u32,         // parte de la tesela que se guarda: esquina…
  ow: u32, oh: u32,         // … y tamaño
  samples: f32, scale: f32,
  what: u32,                // 0 = la luz de la imagen; 1 = la sombra del suelo invisible (una fracción: más de 1 si los objetos lo aclaran); 2 = el fondo desenfocado; 3 = una parte de la luz
  from0: u32, stride: u32,  // con 3: dónde está el primer número, y cada cuántos el de otro píxel
  pad: u32,
}
@group(0) @binding(0) var<uniform> I: Io;
@group(0) @binding(1) var<storage, read> film: array<f32>;
@group(0) @binding(2) var<storage, read_write> net: array<V>;
@group(0) @binding(3) var<storage, read_write> img: array<f32>;

const FILM_STRIDE = 25u;
const PU_MAX = 3.13511904; // PU de 65504, el mayor valor de 16 bits

fn puForward(y: vec3f) -> vec3f {
  let a = 1412.83765 * y;
  let b = 1.64593172 * pow(max(y, vec3f(1e-12)), vec3f(0.431384981)) - 0.00294139609;
  let c = 0.192653254 * log(y + 0.00626026094) + 0.998620152;
  return select(select(c, b, y <= vec3f(0.0322087631)), a, y <= vec3f(1.57945760e-6));
}
fn puInverse(x: vec3f) -> vec3f {
  let a = x / 1412.83765;
  let b = pow(max((x + 0.00294139609) / 1.64593172, vec3f(1e-12)), vec3f(1.0 / 0.431384981));
  let c = exp((x - 0.998620152) / 0.192653254) - 0.00626026094;
  return select(select(c, b, x <= vec3f(0.370974749)), a, x <= vec3f(0.00223151711));
}
fn colorAt(i: u32) -> vec3f {
  let o = i * FILM_STRIDE;
  if (I.what == 3u) {
    let k = I.from0 + i * I.stride;
    return max(vec3f(film[k], film[k + 1u], film[k + 2u]) / I.samples, vec3f(0.0));
  }
  if (I.what == 2u) { return max(vec3f(film[o + 22u], film[o + 23u], film[o + 24u]) / I.samples, vec3f(0.0)); }
  return max(vec3f(film[o] + film[o + 3u], film[o + 1u] + film[o + 4u], film[o + 2u] + film[o + 5u]) / I.samples, vec3f(0.0));
}

/// La luz que tendría el suelo invisible sin nada encima
fn openAt(i: u32) -> vec3f {
  let o = i * FILM_STRIDE;
  return vec3f(film[o + 18u], film[o + 19u], film[o + 20u]);
}
fn isFloor(i: u32) -> bool { return dot(openAt(i), vec3f(1.0)) > 1e-9; }
/// Hasta cuánto lo pueden aclarar los objetos (GLOW en src/render/post.ts)
const GLOW = 100.0;
/// Cuánta le llega, por canal, frente a esa: 1 donde no hay suelo o nada lo cambia
fn shadeAt(i: u32) -> vec3f {
  let o = i * FILM_STRIDE;
  let open = openAt(i);
  return select(vec3f(1.0), clamp(vec3f(film[o + 15u], film[o + 16u], film[o + 17u]) / max(open, vec3f(1e-9)), vec3f(0.0), vec3f(GLOW)), open > vec3f(1e-9));
}

/// Luminancia media de cada bloque de 16×16 (para la exposición con la que entra la imagen en la red)
@compute @workgroup_size(8, 8)
fn bins(@builtin(global_invocation_id) id: vec3u) {
  let bw = (I.width + 15u) / 16u;
  let bh = (I.height + 15u) / 16u;
  if (id.x >= bw || id.y >= bh) { return; }
  var sum = 0.0;
  var n = 0.0;
  for (var y = id.y * 16u; y < min((id.y + 1u) * 16u, I.height); y++) {
    for (var x = id.x * 16u; x < min((id.x + 1u) * 16u, I.width); x++) {
      sum += dot(colorAt(y * I.width + x), vec3f(0.212671, 0.715160, 0.072169));
      n += 1.0;
    }
  }
  img[id.y * bw + id.x] = sum / max(n, 1.0);
}

@compute @workgroup_size(8, 8)
fn load(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= I.w || id.y >= I.h) { return; }
  let x = I.x0 + id.x;
  let y = I.y0 + id.y;
  var c = vec3f(0.0);
  var a = vec3f(0.0);
  var n = vec3f(0.0);
  if (x < I.width && y < I.height) {
    let i = y * I.width + x;
    let o = i * FILM_STRIDE;
    if (I.what == 2u) {
      // El fondo no tiene superficie: su guía es solo qué parte del píxel lo ve
      c = puForward(min(colorAt(i) * I.scale, vec3f(65504.0))) / PU_MAX;
      a = vec3f(1.0 - clamp(film[o + 14u] / I.samples, 0.0, 1.0));
      n = vec3f(0.5);
    } else if (I.what != 1u) {
      c = puForward(min(colorAt(i) * I.scale, vec3f(65504.0))) / PU_MAX;
      a = clamp(vec3f(film[o + 6u], film[o + 7u], film[o + 8u]) / I.samples, vec3f(0.0), vec3f(1.0));
      n = clamp(vec3f(film[o + 9u], film[o + 10u], film[o + 11u]) / I.samples, vec3f(-1.0), vec3f(1.0)) * 0.5 + 0.5;
    } else {
      // El suelo es liso y blanco; lo que tapan los objetos se marca con otra guía para que no se mezcle
      // Una mesa que recoge sombras tiene cantos, y el suelo invisible, su horizonte: donde no hay nada, como si siguiera, que en un borde de la guía la red pinta una raya
      let ground = select(0.0, 1.0, isFloor(i) || film[o + 14u] <= 0.0);
      c = puForward(shadeAt(i) * I.scale) / PU_MAX;
      a = vec3f(ground);
      n = vec3f(0.5, 0.5, 0.5 + 0.5 * ground);
    }
  }
  // Los tensores van por grupos de cuatro canales: todo el primero y luego el segundo (net.ts)
  let k = id.y * I.w + id.x;
  let plane = I.w * I.h;
  net[k] = V(vec4f(c, a.x));
  net[k + plane] = V(vec4f(a.yz, n.xy));
  net[k + 2u * plane] = V(vec4f(n.z, 0.0, 0.0, 0.0));
}

@compute @workgroup_size(8, 8)
fn save(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= I.ow || id.y >= I.oh) { return; }
  let v = max(vec4f(net[(I.oy + id.y) * I.w + I.ox + id.x]).xyz, vec3f(0.0));
  var c = puInverse(v * PU_MAX) / I.scale;
  let at = (I.y0 + I.oy + id.y) * I.width + I.x0 + I.ox + id.x;
  if (I.what == 1u) { c = select(vec3f(1.0), clamp(c, vec3f(0.0), vec3f(GLOW)), isFloor(at)); }
  let o = at * 3u;
  img[o] = c.x;
  img[o + 1u] = c.y;
  img[o + 2u] = c.z;
}
