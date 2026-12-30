// El revelado de un fotograma de vídeo en la tarjeta: resplandor, exposición, curva de tono, fondo, viñeta y tramado, y ocho bits por color. Las mismas
// cuentas que `develop` en src/render/post.ts y las curvas de tone.ts, que sigue haciendo las fotos sueltas: test/temporal.test.ts comprueba que
// dan lo mismo. Sin números sobre la imagen (de eso se ocupa src/video/watch.ts).

struct Look {
  width: u32, height: u32,
  tone: u32,        // 0 agx · 1 neutral · 2 filmic
  behind: u32,      // 0 un color, que sale exacto · 1 lo mismo, con aire por medio · 2 el entorno, ya sumado a la luz si es borroso ·
                    // 3 nada: transparente · 4 lo mismo, con aire por medio
  gain: vec3f, contrast: f32,
  saturation: f32, bloom: f32, vignette: f32,
  flags: u32,       // 1 = hay suelo invisible · 2 = el entorno va aparte, en `sky` · 4 = hay algo que arrastra el viento, en `sky` desde `drift`
  // El resplandor: de qué piso se lee y en cuál se escribe (dónde empieza y cuánto mide cada uno), y cuánto pesan los dos al volver a subir
  from0: u32, fromW: u32, fromH: u32, to: u32,
  toW: u32, toH: u32, own: f32, wide: f32,
  halo: u32, objects: u32, hist: u32, sky: u32,
  faded: f32, drift: u32, lift: f32, vivid: f32,
}
@group(0) @binding(0) var<uniform> L: Look;
/// La luz (tres números y lo que tapa cada píxel) y qué parte le queda al suelo (lo mismo)
@group(0) @binding(1) var<storage, read> image: array<f32>;
@group(0) @binding(2) var<storage, read> shade: array<f32>;
/// El color de fondo de cada fila, tal como tiene que salir, y la luz que daría ese color: ocho números
@group(0) @binding(3) var<storage, read> rows: array<f32>;
/// Lo apuntado de los fotogramas: el objeto de cada píxel
@group(0) @binding(4) var<storage, read> hist: array<u32>;
@group(0) @binding(5) var<storage, read_write> levels: array<f32>;
@group(0) @binding(6) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(7) var<storage, read_write> boxes: array<atomic<u32>>;
/// El entorno que se ve detrás, dos palabras por píxel
@group(0) @binding(8) var<storage, read> sky: array<u32>;

fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn skyAt(i: u32) -> vec3f { return vec3f(unpack2x16float(sky[L.sky + i * 2u]), unpack2x16float(sky[L.sky + i * 2u + 1u]).x); }

fn shadeAt(i: u32) -> vec3f {
  if ((L.flags & 1u) == 0u) { return vec3f(1.0); }
  return vec3f(shade[i * 4u], shade[i * 4u + 1u], shade[i * 4u + 2u]);
}
/// La luz de un píxel por lo que tapa, con el entorno ya detrás si se ve
fn lightAt(i: u32) -> vec3f {
  let c = vec3f(image[i * 4u], image[i * 4u + 1u], image[i * 4u + 2u]);
  if ((L.flags & 2u) == 0u) { return swept(i, c); }
  return swept(i, c + skyAt(i) * max(0.0, 1.0 - image[i * 4u + 3u]) * shadeAt(i));
}
/// Con lo que arrastra el viento por delante (drift.wgsl): cuánto tapa y su luz
fn swept(i: u32, c: vec3f) -> vec3f {
  if ((L.flags & 4u) == 0u) { return c; }
  let a = unpack2x16float(sky[L.drift + i * 2u]);
  let b = unpack2x16float(sky[L.drift + i * 2u + 1u]);
  return c * (1.0 - b.y) + vec3f(a, b.x);
}

// ------------------------------------------------------------------ resplandor (glow en post.ts)

fn level(at: u32, w: u32, x: u32, y: u32) -> vec3f {
  let o = at + (y * w + x) * 3u;
  return vec3f(levels[o], levels[o + 1u], levels[o + 2u]);
}
fn put(at: u32, w: u32, x: u32, y: u32, c: vec3f) {
  let o = at + (y * w + x) * 3u;
  levels[o] = c.x;
  levels[o + 1u] = c.y;
  levels[o + 2u] = c.z;
}
@compute @workgroup_size(8, 8)
fn first(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.width || id.y >= L.height) { return; }
  put(L.to, L.width, id.x, id.y, lightAt(id.y * L.width + id.x));
}
/// A la mitad, con un filtro 1-3-3-1 por columnas y por filas
@compute @workgroup_size(8, 8)
fn shrink(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.toW || id.y >= L.toH) { return; }
  var c = vec3f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let x = u32(clamp(i32(id.x) * 2 + i - 1, 0, i32(L.fromW) - 1));
      let y = u32(clamp(i32(id.y) * 2 + j - 1, 0, i32(L.fromH) - 1));
      c += level(L.from0, L.fromW, x, y) * select(1.0, 3.0, i == 1 || i == 2) * select(1.0, 3.0, j == 1 || j == 2);
    }
  }
  put(L.to, L.toW, id.x, id.y, c / 64.0);
}
/// Agranda el piso de abajo y lo mezcla con este
@compute @workgroup_size(8, 8)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.toW || id.y >= L.toH) { return; }
  let f = max((vec2f(id.xy) - 0.5) * 0.5, vec2f(0.0));
  let a = vec2u(f);
  let b = min(a + 1u, vec2u(L.fromW, L.fromH) - 1u);
  let t = f - vec2f(a);
  let wide = mix(mix(level(L.from0, L.fromW, a.x, a.y), level(L.from0, L.fromW, a.x, b.y), t.y), mix(level(L.from0, L.fromW, b.x, a.y), level(L.from0, L.fromW, b.x, b.y), t.y), t.x);
  put(L.to, L.toW, id.x, id.y, level(L.to, L.toW, id.x, id.y) * L.own + wide * L.wide);
}

// ------------------------------------------------------------------ curvas (tone.ts)

/// AgX entera, como en tone.ts: el paso de luz de 0 a 1, la curva, y lo que hace falta para que cada color conserve su tono y quepa en la pantalla
const PIVOT = 0.60606061;
const KNEE = 0.48943709;
const AGX_TOE = -0.56567561;
const AGX_SHOULDER = 0.71519829;
fn agxStop(v: vec3f) -> vec3f { return saturate(PIVOT + log2(max(v, vec3f(1e-10)) / 0.18) / 16.5 * L.contrast); }
fn agxFilm(x: vec3f) -> vec3f {
  let k = select(vec3f(AGX_SHOULDER), vec3f(AGX_TOE), x < vec3f(PIVOT));
  let t = 2.4 * (x - PIVOT) / k;
  return pow(max(k * t / pow(1.0 + pow(max(t, vec3f(0.0)), vec3f(1.5)), vec3f(0.66666667)) + KNEE, vec3f(0.0)), vec3f(2.4));
}
/// Trae adentro un color con algún canal negativo: se aclara lo justo y se oscurece hasta que brille lo mismo
fn agxInside(c: vec3f, w: vec3f) -> vec3f {
  let lo = min(c.x, min(c.y, c.z));
  if (lo >= 0.0) { return c; }
  let hi = max(c.x, max(c.y, c.z));
  let y = dot(c, w);
  let was = 2.0 * y - lo;
  let now = was - lo;
  return (c - lo) * select(1.0, was / now, now > was && now > 0.0);
}
fn agx(c: vec3f) -> vec3f {
  let w = vec3f(dot(c, vec3f(0.6274, 0.3293, 0.0433)), dot(c, vec3f(0.0691, 0.9195, 0.0113)), dot(c, vec3f(0.0164, 0.088, 0.8956)));
  let x = agxStop(vec3f(dot(w, vec3f(0.856627153, 0.095121241, 0.048251606)), dot(w, vec3f(0.137318973, 0.761241991, 0.101439036)), dot(w, vec3f(0.111898213, 0.076799419, 0.811302368))));
  let p = exp2(16.5 * x);
  var f = agxFilm(x);
  let ph = max(p.x, max(p.y, p.z));
  let pl = min(p.x, min(p.y, p.z));
  let fh = max(f.x, max(f.y, f.z));
  let fl = min(f.x, min(f.y, f.z));
  if (ph - pl > 1e-6 * ph && fh - fl > 1e-9) {
    // El tono es dónde cae el canal de en medio entre los otros dos: la curva lo corre, y aquí se queda a cuatro décimas de camino
    let a = (p - pl) / (ph - pl);
    f = fl + mix(a, (f - fl) / (fh - fl), 0.4) * (fh - fl);
  }
  let o = agxInside(vec3f(dot(f, vec3f(1.127100582, -0.110606643, -0.016493939)), dot(f, vec3f(-0.141329763, 1.157823702, -0.016493939)), dot(f, vec3f(-0.141329763, -0.110606643, 1.251936407))), vec3f(0.2627, 0.678, 0.0593));
  return saturate(agxInside(vec3f(dot(o, vec3f(1.6605, -0.5876, -0.0728)), dot(o, vec3f(-0.1246, 1.1329, -0.0083)), dot(o, vec3f(-0.0182, -0.1006, 1.1187))), vec3f(0.2126, 0.7152, 0.0722)));
}
fn hill(v: vec3f) -> vec3f { return (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081); }
/// Lo oscuro va perdiendo color, como en una película
fn toneOf(c0: vec3f) -> vec3f {
  let c = curveOf(c0);
  let l = lum(c);
  return l + (c - l) * (1.0 - L.faded * exp(-l / 0.2));
}
/// Cuánto tiene de color puro: 0 si en el canal que menos queda algo de luz, 1 si no queda nada
fn pure(c: vec3f) -> f32 {
  let hi = max(c.x, max(c.y, c.z));
  return select(0.0, smoothstep(0.85, 1.0, 1.0 - min(c.x, min(c.y, c.z)) / max(hi, 1e-12)), hi > 0.0);
}
fn curveOf(c0: vec3f) -> vec3f {
  var c = c0 * L.gain;
  if (L.saturation != 1.0) {
    let l = lum(c);
    c = l + mix(L.saturation, 1.0, L.vivid * pure(c)) * (c - l);
  }
  c += L.lift;
  if (L.tone == 0u) { return agx(c); }
  if (L.contrast != 1.0) { c = select(vec3f(0.0), 0.18 * pow(max(c, vec3f(1e-12)) / 0.18, vec3f(L.contrast)), c > vec3f(0.0)); }
  if (L.tone == 1u) {
    let x = min(c.x, min(c.y, c.z));
    c -= select(0.04, x - 6.25 * x * x, x < 0.08);
    let peak = max(c.x, max(c.y, c.z));
    if (peak >= 0.76) {
      let to = 1.0 - 0.0576 / (peak + 0.24 - 0.76);
      c *= to / peak;
      c += (to - c) * (1.0 - 1.0 / (0.15 * (peak - to) + 1.0));
    }
    return saturate(c);
  }
  c /= 0.6;
  let f = hill(vec3f(dot(c, vec3f(0.59719, 0.35458, 0.04823)), dot(c, vec3f(0.076, 0.90834, 0.01566)), dot(c, vec3f(0.0284, 0.13383, 0.83777))));
  return saturate(vec3f(dot(f, vec3f(1.60475, -0.53108, -0.07367)), dot(f, vec3f(-0.10208, 1.10813, -0.00605)), dot(f, vec3f(-0.00327, -0.07276, 1.07602))));
}
fn encode(v: vec3f) -> vec3f {
  let c = saturate(v);
  return 255.0 * select(1.055 * pow(max(c, vec3f(1e-12)), vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}
/// Tramado triangular de ±1 nivel: el mismo azulejo de 128 × 128
fn chance(i: u32, k: u32) -> f32 {
  var h = ((i + 1u) * 0x9e3779b1u) ^ ((k + 7u) * 0x85ebca6bu);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  return f32(h >> 8u) / 16777216.0;
}
fn dither(x: u32, y: u32) -> vec3f {
  let d = ((y & 127u) * 128u + (x & 127u)) * 3u;
  return vec3f(chance(d, 1u) + chance(d, 2u), chance(d + 1u, 1u) + chance(d + 1u, 2u), chance(d + 2u, 1u) + chance(d + 2u, 2u)) - 1.0;
}
/// Un color de fondo con `k` veces su luz: exacto hasta su sitio y, por encima, se acerca al blanco sin pasarse
fn lighten(v: vec3f, k: vec3f) -> vec3f {
  return select(1.0 - (1.0 - v) * exp(-v * (k - 1.0) / max(1.0 - v, vec3f(1e-9))), min(v * k, max(vec3f(1.0), v)), (k <= vec3f(1.0)) | (v >= vec3f(1.0)));
}

@compute @workgroup_size(8, 8)
fn reveal(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.width || id.y >= L.height) { return; }
  let i = id.y * L.width + id.x;
  let light = lightAt(i);
  let cover = min(image[i * 4u + 3u], 1.0);
  let miss = 1.0 - cover;
  let left = shadeAt(i);
  var halo = vec3f(0.0);
  if (L.bloom > 0.0) { halo = level(L.halo, L.width, id.x, id.y); }
  var fade = 1.0;
  if (L.vignette > 0.0) {
    let half = vec2f(f32(L.width), f32(L.height)) * 0.5;
    let d = vec2f(id.xy) + 0.5 - half;
    let r2 = dot(d, d) / dot(half, half);
    fade = 1.0 - L.vignette * r2 * (0.4 + 0.6 * r2);
  }
  let r = id.y * 8u;
  let row = vec3f(rows[r], rows[r + 1u], rows[r + 2u]);
  let back = vec3f(rows[r + 4u], rows[r + 5u], rows[r + 6u]);
  var c: vec3f;
  var see = 1.0;
  if (L.behind > 2u) {
    // La sombra del suelo se guarda como opacidad, y lo que brilla sin tapar necesita algo de ella para verse
    let dim = max(0.0, 1.0 - lum(left));
    if (L.behind == 4u) {
      c = toneOf(light);
      see = min(1.0, max(cover + miss * dim, max(c.x, max(c.y, c.z))));
    } else {
      see = cover + miss * dim;
      if (cover > 0.0) { c = toneOf(light / cover) * cover; }
    }
    c = c / max(see, 1e-6);
  } else if (L.behind == 2u) { c = toneOf((light * (1.0 - L.bloom) + halo * L.bloom) * fade); }
  else if (L.behind == 1u) {
    // Una llama brilla aunque no tape nada, y el humo deja ver a medias: la luz y el fondo se suman antes de la curva
    c = toneOf((light * (1.0 - L.bloom) + halo * L.bloom + back * miss * left) * fade);
    if (miss > 0.0) { c += (lighten(row, left) * fade - toneOf(back * left * fade)) * miss; }
  } else {
    // Lo de delante con su curva y, aparte, el fondo: un color de fondo pedido tiene que salir exacto
    var front = vec3f(0.0);
    if (cover > 0.0) { front = toneOf(light * (fade * (1.0 - L.bloom) / cover) + halo * (L.bloom * fade)); }
    var b = lighten(row, left) * fade;
    if (L.bloom > 0.0 && cover < 1.0) { b += toneOf(halo * L.bloom) * (1.0 - b); }
    c = front * cover + b * miss;
  }
  let q = vec3u(clamp(floor(encode(c) + dither(id.x, id.y) + 0.5), vec3f(0.0), vec3f(255.0)));
  pixels[i] = q.x | (q.y << 8u) | (q.z << 16u) | (u32(see * 255.0 + 0.5) << 24u);
}

/// Cuántos píxeles ocupa cada objeto, y su caja: cinco números por objeto (cuántos, izquierda, arriba, derecha y abajo)
@compute @workgroup_size(8, 8)
fn tally(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.width || id.y >= L.height) { return; }
  let k = hist[L.hist + (id.y * L.width + id.x) * 8u + 5u] & 0xffffu;
  if (k == 0u || k > L.objects) { return; }
  let o = (k - 1u) * 5u;
  atomicAdd(&boxes[o], 1u);
  // Lo de la izquierda y lo de arriba, al revés: así un cero es que no hay nada
  atomicMax(&boxes[o + 1u], L.width - id.x);
  atomicMax(&boxes[o + 2u], L.height - id.y);
  atomicMax(&boxes[o + 3u], id.x + 1u);
  atomicMax(&boxes[o + 4u], id.y + 1u);
}
