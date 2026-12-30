// Limpiar un vídeo con los fotogramas de alrededor (temporal.ts explica por qué así). Cada fotograma se traza con pocas muestras; aquí se apunta lo
// que hace falta recordar de él, se busca dónde está en los de antes y en los de después lo que se ve en cada píxel, y se juntan. El resultado
// tiene la forma de una película (la de path.wgsl) y sigue por el filtro neuronal de siempre. Después, ya limpios, se asientan entre ellos.
//
// Una regla sale de medir: al juntar, del otro fotograma se coge el píxel MÁS CERCANO y nunca se interpola. Interpolar convierte el ruido suelto en
// manchas, y la red, que lo espera suelto, las toma por dibujo: el error se dobla.

struct Seat { eye: vec3f, tanX: f32, right: vec3f, tanY: f32, up: vec3f, shiftX: f32, fwd: vec3f, shiftY: f32 }
struct Clip {
  width: u32, height: u32,
  // Muestras que lleva cada píxel de este fotograma, sin contar las de más, y por cuánto se multiplica la luz para compararla a ojo
  samples: f32, gain: f32,
  // Qué se hace: 0 = la luz de las cosas; 1 = la sombra del suelo invisible
  what: u32, flags: u32,
  // Los fotogramas de la ventana: cuántos, cuál de ellos es el que se hace, y desde cuáles no se sabe seguir hasta el siguiente (un bit cada uno)
  count: u32, own: u32, broken: u32,
  floorZ: f32, h: f32,
  // En cuál se escribe (apuntar y dar la vuelta) y el de antes; en la lista de la historia y en la de los limpios
  now: u32, before: u32, clean: u32,
  // El movimiento que se mira al buscar mezclas: 6 = hasta el siguiente, 7 = hasta el anterior
  link: u32,
  // Entre qué dos necesidades está lo que se pone en la lista (de 0 a 255; ver `want`), cada una en 16 bits
  needs: u32,
  // Dónde se guarda cada uno de la ventana: en la historia y en la lista de los limpios. En los dos números que le sobran al primero, lo que dobla la lente
  slots: array<vec4u, 7>,
  seats: array<Seat, 7>,
  // Las cámaras que no son la de siempre: `gaze` y `piece` de Glass
  gaze: vec4f,
  piece: vec4f,
}
const C_ORTHO = 1u;
/// El fondo desenfocado va en la película: se junta con lo demás, como una cosa blanca que da su luz
const C_BACK = 2u;
/// Y se ve el suelo invisible: la sombra que lleva oscurece ese fondo
const C_FLOOR = 4u;
/// Se apunta otra vez, con las muestras de más: de dónde es cada cosa y a dónde va ya se sabe
const C_AGAIN = 8u;
/// En la mesa está ya lo que necesita la sombra del suelo
const C_GROUND = 16u;
/// Hay cosas que recogen sombras: a qué distancia están va en la película
const C_CATCH = 32u;
/// Hay cosas que no todos los rayos ven: qué parte del fondo recoge sombras y cuánto se ve de él va detrás de la película
const C_PICKY = 64u;
/// Por un vidrio se ve el fondo
const C_SHEER = 128u;
/// Un ojo de pez, o la esfera desenrollada
const C_FISH = 256u;
const C_ROUND = 512u;

@group(0) @binding(0) var<uniform> C: Clip;
@group(0) @binding(1) var<storage, read> film: array<f32>;
// Historia, 10 palabras por píxel y fotograma: 0 luz entre color, rojo y verde · 1 azul, y su ruido · 2 color, con lo que tapa del fondo
// en el cuarto byte (de 0 a 240) · 3 normal, 10 bits por eje · 4 a qué distancia está lo que se ve · 5 objeto, y marcas en el último byte (1 = vidrio
// macizo, 2 = lo que se ve está más allá de lo que se toca, 4 = todas las muestras dan en ese objeto, 8 = se mezcla con otro que se mueve distinto; en los
// cuatro bits altos, cuántas veces más muestras lleva que las normales; y el bit 16, si está en una silueta: el canto de algo contra el fondo) · 6 movimiento hasta el siguiente · 7 hasta el anterior, en píxeles. Y aparte, detrás de las
// ocho de todos: la luz emborronada, para comparar sin que estorbe el ruido, y cuánta hay en el punto mismo, con su ruido
@group(0) @binding(2) var<storage, read_write> hist: array<u32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;
// Los ya limpios: dos palabras por píxel y fotograma (rojo y verde; azul y lo que tapa)
// Mientras se emborrona y se reparten muestras, una mesa: cuatro palabras por píxel, y detrás de todas, otra
@group(0) @binding(4) var<storage, read_write> clean: array<u32>;
/// Cuántos píxeles hay en la lista de los que necesitan muestras de más; cuántos hay de cada necesidad, lo que han costado todos ellos, en tramos; en cuántos se
/// ve el suelo invisible; y en cuántos se puede comparar la luz con la del fotograma de antes, y en cuántos de ellos ha cambiado
@group(0) @binding(5) var<storage, read_write> tally: array<atomic<u32>, 516>;

const FILM_STRIDE = 25u;
const TOUCH_STRIDE = 7u;
/// Cuántos fotogramas se recuerdan
override RING: u32 = 8u;
const LOST = 1e4;
/// Lo que se suma al color antes de dividir la luz por él: lo negro no la dispara
const FLOOR = 0.02;
/// Lo que está en el fondo, sin nada delante: a una distancia a la que moverse ya no se nota
const AWAY = 1e6;
const NOBODY = 0xffffu;

fn cells() -> u32 { return C.width * C.height; }
fn cell(slot: u32, i: u32) -> u32 { return (slot * cells() + i) * 8u; }
fn softAt(slot: u32, i: u32) -> u32 { return RING * cells() * 8u + slot * cells() + i; }
fn fineAt(slot: u32, i: u32) -> vec2f { return unpack2x16float(hist[RING * cells() * 9u + slot * cells() + i]); }

/// La curva en la que se comparan colores: la de la red, que reparte la luz como la ve el ojo. De 0 a 1
fn curve(y0: vec3f) -> vec3f {
  let y = max(y0, vec3f(0.0));
  let a = 1412.83765 * y;
  let b = 1.64593172 * pow(max(y, vec3f(1e-12)), vec3f(0.431384981)) - 0.00294139609;
  let c = 0.192653254 * log(y + 0.00626026094) + 0.998620152;
  return select(select(c, b, y <= vec3f(0.0322087631)), a, y <= vec3f(1.57945760e-6)) / 3.13511904;
}
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
/// Cuánto sube la curva ahí
fn slopeAt(l: f32) -> f32 {
  let step = 0.05 * l + 1e-4;
  return (curve(vec3f(l + step)).x - curve(vec3f(l)).x) / step;
}
fn pack10(v: vec3f) -> u32 {
  let q = vec3u(clamp(v, vec3f(0.0), vec3f(1.0)) * 1023.0 + 0.5);
  return q.x | (q.y << 10u) | (q.z << 20u);
}
fn unpack10(w: u32) -> vec3f { return vec3f(vec3u(w & 1023u, (w >> 10u) & 1023u, (w >> 20u) & 1023u)) / 1023.0; }

fn lightAt(at: u32) -> vec3f { return vec3f(unpack2x16float(hist[at]), unpack2x16float(hist[at + 1u]).x); }
/// Al apuntar, la varianza de su luz; ya emborronado (softY), lo que baila la luz emborronada
fn noiseAt(at: u32) -> f32 { return unpack2x16float(hist[at + 1u]).y; }
/// La luz tal como llegó
fn seenLight(at: u32) -> vec3f { return lightAt(at) * (unpack4x8unorm(hist[at + 2u]).xyz + FLOOR); }
fn tintAt(at: u32) -> vec4f { return unpack4x8unorm(hist[at + 2u]) * vec4f(1.0, 1.0, 1.0, 255.0 / 240.0); }
fn normalAt(at: u32) -> vec3f { return unpack10(hist[at + 3u]) * 2.0 - 1.0; }
/// La luz que tendría el suelo sin nada encima, con 9 bits por color y 5 de exponente común
fn packBare(c: vec3f) -> u32 {
  let top = max(c.x, max(c.y, c.z));
  if (!(top > 3e-5)) { return 0u; }
  let e = clamp(floor(log2(top)) + 16.0, 0.0, 31.0);
  let q = vec3u(clamp(c * exp2(24.0 - e) + 0.5, vec3f(0.0), vec3f(511.0)));
  return q.x | (q.y << 9u) | (q.z << 18u) | (u32(e) << 27u);
}
fn bareAt(at: u32) -> vec3f {
  let v = hist[at + 3u];
  return vec3f(vec3u(v & 511u, (v >> 9u) & 511u, (v >> 18u) & 511u)) * exp2(f32(v >> 27u) - 24.0);
}
fn objAt(at: u32) -> u32 { return hist[at + 5u] & 0xffffu; }
fn rimAt(at: u32) -> bool { return (hist[at + 5u] & RIM) != 0u; }
const RIM = 0x10000u;

fn bend() -> vec2f { return bitcast<vec2f>(C.slots[0].zw); }
/// La cámara de un fotograma de la ventana (lens.wgsl)
fn glassOf(k: u32) -> Glass {
  let s = C.seats[k];
  let kind = select(select(select(L_NORMAL, L_FLAT, (C.flags & C_ORTHO) != 0u), L_FISH, (C.flags & C_FISH) != 0u), L_SPHERE, (C.flags & C_ROUND) != 0u);
  return Glass(s.eye, s.tanX, s.right, s.tanY, s.up, kind, s.fwd, vec2f(s.shiftX, s.shiftY), bend(), C.gaze, C.piece);
}
/// El rayo que sale por el centro de un píxel, y en cuál cae un punto del mundo (los centros, en números enteros; z: su distancia, negativa detrás), visto con el
/// ojo del píxel `me`
struct Ray { o: vec3f, d: vec3f }
fn rayAt(k: u32, p: vec2f) -> Ray {
  let c = glassOf(k);
  let g = (p + 0.5) / vec2f(f32(C.width), f32(C.height));
  let l = lineOf(c, g, sideOf(c, g));
  return Ray(l.o, l.d);
}
fn seenAt(k: u32, p: vec3f, me: vec2f) -> vec3f {
  let c = glassOf(k);
  let size = vec2f(f32(C.width), f32(C.height));
  let v = spotOf(c, p, sideOf(c, (me + 0.5) / size));
  return vec3f(v.xy * size - 0.5, v.z);
}
fn inside(p: vec2f) -> bool { return p.x > -0.5 && p.y > -0.5 && p.x < f32(C.width) - 0.5 && p.y < f32(C.height) - 0.5; }
fn cellOf(p: vec2f) -> u32 { return u32(round(p.y)) * C.width + u32(round(p.x)); }
/// Un vecino de un píxel; en el borde, el del borde
fn near(p: vec2f, x: i32, y: i32) -> u32 {
  let q = clamp(vec2i(round(p)) + vec2i(x, y), vec2i(0), vec2i(i32(C.width) - 1, i32(C.height) - 1));
  return u32(q.y) * C.width + u32(q.x);
}

// ------------------------------------------------------------------ apuntar un fotograma

/// Las muestras que ha recibido un píxel de la película
fn samplesAt(i: u32) -> f32 { return max(film[cells() * FILM_STRIDE + i * TOUCH_STRIDE + 4u], 1.0); }
/// Qué parte de su luz le queda al suelo invisible, por canal (w = 0: ahí no se ve)
fn leftAt(o: u32) -> vec4f {
  let open = vec3f(film[o + 18u], film[o + 19u], film[o + 20u]);
  if (!(dot(open, vec3f(1.0)) > 1e-9)) { return vec4f(1.0, 1.0, 1.0, 0.0); }
  return vec4f(select(vec3f(1.0), clamp(vec3f(film[o + 15u], film[o + 16u], film[o + 17u]) / max(open, vec3f(1e-9)), vec3f(0.0), vec3f(100.0)), open > vec3f(1e-9)), 1.0);
}

/// Lo mismo con las pocas muestras de un solo fotograma. Dividir ahí lo que llega por lo que llegaría sale más oscuro y a manchas: se mira la luz que falta, y
/// contra la media de los de al lado, que sin nada encima es casi igual. Donde no falta nada da 1 justo, sin ruido
fn fewLeftAt(id: vec2u) -> vec3f {
  let o = (id.y * C.width + id.x) * FILM_STRIDE;
  let open = vec3f(film[o + 18u], film[o + 19u], film[o + 20u]);
  if (!(dot(open, vec3f(1.0)) > 1e-9)) { return vec3f(1.0); }
  let lost = (open - vec3f(film[o + 15u], film[o + 16u], film[o + 17u])) / samplesAt(id.y * C.width + id.x);
  var sum = vec3f(0.0);
  var n = 0.0;
  for (var y = -4; y <= 4; y += 2) {
    for (var x = -4; x <= 4; x += 2) {
      let i = near(vec2f(id), x, y);
      let e = vec3f(film[i * FILM_STRIDE + 18u], film[i * FILM_STRIDE + 19u], film[i * FILM_STRIDE + 20u]);
      if (dot(e, vec3f(1.0)) > 1e-9) {
        sum += e / samplesAt(i);
        n += 1.0;
      }
    }
  }
  return vec3f(1.0) - lost / max(sum / n, vec3f(1e-9));
}

/// Lo que se ve del fondo, y qué parte de ello recoge sombras (w). Como `onlyThere` en src/render/post.ts, con el color hasta 1
fn behindAt(i: u32) -> vec4f {
  let e = cells() * (FILM_STRIDE + TOUCH_STRIDE + 1u) + i * 4u;
  let c = vec3f(film[e + 1u], film[e + 2u], film[e + 3u]);
  let all = lum(c);
  if (!(all > 1e-6)) { return vec4f(1.0, 1.0, 1.0, 0.0); }
  return vec4f(select(vec3f(1.0), c / max(c.x, max(c.y, c.z)), (C.flags & C_SHEER) != 0u), min(film[e] / all, 1.0));
}
/// ¿Se ve teñido?
fn stained(c: vec3f) -> bool { return min(c.x, min(c.y, c.z)) < 0.98; }

@compute @workgroup_size(8, 8)
fn note(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let o = i * FILM_STRIDE;
  let at = cell(C.now, i);
  let S = samplesAt(i);
  var light = vec3f(0.0);
  var tint = vec3f(1.0);
  var normal = vec3f(0.0);
  var cover = film[o + 14u] / S;
  var far = AWAY;
  var obj = 0u;
  var noise = 0.0;
  var whole = true;
  if (C.what == 0u) {
    light = max(vec3f(film[o] + film[o + 3u], film[o + 1u] + film[o + 4u], film[o + 2u] + film[o + 5u]) / S, vec3f(0.0));
    let l = lum(light);
    noise = max(0.0, film[o + 13u] / S - l * l) / max(S - 1.0, 1.0);
    tint = clamp(vec3f(film[o + 6u], film[o + 7u], film[o + 8u]) / S, vec3f(0.0), vec3f(1.0));
    normal = vec3f(film[o + 9u], film[o + 10u], film[o + 11u]) / S;
    if (cover > 1e-3) {
      far = film[o + 12u];
      obj = u32(film[o + 21u]);
      whole = film[cells() * FILM_STRIDE + i * TOUCH_STRIDE + 3u] > S - 0.5;
    }
    if ((C.flags & C_BACK) != 0u) {
      var left = vec3f(1.0);
      if ((C.flags & C_FLOOR) != 0u) { left = fewLeftAt(id.xy); }
      light = max(light + max(vec3f(film[o + 22u], film[o + 23u], film[o + 24u]) / S, vec3f(0.0)) * left, vec3f(0.0));
      tint = min(tint + max(0.0, 1.0 - cover), vec3f(1.0));
    }
  } else {
    // Del suelo se juntan la luz que le llega y, en el sitio de la normal, la que tendría vacío: dividirlas ya aquí, con cuatro muestras, sale más oscuro
    let left = leftAt(o);
    light = vec3f(film[o + 15u], film[o + 16u], film[o + 17u]) / S;
    cover = left.w;
    obj = select(0u, NOBODY, left.w > 0.0);
    if ((C.flags & C_PICKY) != 0u) {
      let v = behindAt(i);
      cover = v.w;
      tint = v.xyz;
    }
    let r = rayAt(C.own, vec2f(id.xy));
    if (r.d.z < -1e-9 && r.o.z > C.floorZ) { far = (C.floorZ - r.o.z) / r.d.z; }
    if ((C.flags & C_CATCH) != 0u && film[o + 12u] > 0.0) { far = film[o + 12u]; }
  }
  // El color, ya con la precisión con la que se guarda: al volver a multiplicar sale la misma luz
  let paint = pack4x8unorm(vec4f(tint, clamp(cover, 0.0, 1.0) * (240.0 / 255.0)));
  light = min(light / (unpack4x8unorm(paint).xyz + FLOOR), vec3f(6e4));
  hist[at] = pack2x16float(light.xy);
  hist[at + 1u] = pack2x16float(vec2f(light.z, min(noise, 6e4)));
  hist[at + 2u] = paint;
  hist[at + 3u] = pack10(normal * 0.5 + 0.5);
  if (C.what == 1u) { hist[at + 3u] = packBare(vec3f(film[o + 18u], film[o + 19u], film[o + 20u]) / S); }
  hist[at + 4u] = bitcast<u32>(far);
  let more = u32(clamp(round(S / C.samples) - 1.0, 0.0, 15.0)) << 28u;
  if ((C.flags & C_AGAIN) != 0u) {
    hist[at + 5u] = (hist[at + 5u] & 0x0bffffffu) | select(0u, 4u << 24u, whole) | more;
    return;
  }
  hist[at + 5u] = obj | select(0u, 2u << 24u, obj == 0u || C.what == 1u) | select(0u, 4u << 24u, whole) | more;
  hist[at + 6u] = pack2x16float(vec2f(LOST));
  hist[at + 7u] = pack2x16float(vec2f(LOST));
}

/// La luz emborronada: primero a lo ancho (en la mesa) y luego a lo alto. El color, menos
@compute @workgroup_size(8, 8)
fn softX(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let p = vec2f(id.xy);
  var a = vec4f(0.0);
  var b = vec4f(0.0);
  var e = 0.0;
  var fine = vec2f(0.0);
  for (var k = -6; k <= 6; k++) {
    let at = cell(C.now, near(p, k, 0));
    let w = vec2f(exp(-f32(k * k) / 12.5), exp(-f32(k * k) / 2.0));
    if (C.what == 1u) {
      a += w.x * vec4f(seenLight(at), 1.0);
      b += w.x * vec4f(bareAt(at), 1.0);
      // Lo que baila sale de lo que se aparta un píxel del de al lado: la sombra de verdad casi no cambia de uno a otro
      let next = cell(C.now, near(p, k + 1, 0));
      let c = vec2f(lum(bareAt(at)), lum(bareAt(next)));
      let u = (lum(seenLight(at)) * c.y - lum(seenLight(next)) * c.x) / max(c.x + c.y, 1e-9);
      e += w.x * w.x * 2.0 * u * u;
      continue;
    }
    let c = tintAt(at).xyz + FLOOR;
    a += w.x * vec4f(min(lightAt(at) * C.gain, vec3f(8.0)), 1.0);
    b += w.y * vec4f(c, 1.0);
    let v = fineWeight(k);
    fine += vec2f(v * lum(lightAt(at) * c), v * v * noiseAt(at) * C.gain) * C.gain;
    e += w.x * w.x * min(noiseAt(at) * C.gain * C.gain / (lum(c) * lum(c)), 16.0);
  }
  let o = (id.y * C.width + id.x) * 4u;
  let c = a.xyz / a.w;
  let t = b.xyz / b.w;
  clean[o] = pack2x16float(c.xy);
  clean[o + 1u] = pack2x16float(vec2f(c.z, e / (a.w * a.w)));
  clean[o + 2u] = pack2x16float(t.xy);
  clean[o + 3u] = pack2x16float(vec2f(t.z, min(fine.x, 6e4)));
  clean[cells() * 4u + id.y * C.width + id.x] = bitcast<u32>(fine.y);
}
/// Un emborronado de nada: lo justo para quitar el escalón de un píxel a otro
fn fineWeight(k: i32) -> f32 { return exp(-f32(k * k) / 1.28) / 2.0054; }
@compute @workgroup_size(8, 8)
fn softY(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let p = vec2f(id.xy);
  var a = vec4f(0.0);
  var b = vec4f(0.0);
  var e = 0.0;
  var fine = vec2f(0.0);
  for (var k = -6; k <= 6; k++) {
    let o = near(p, 0, k) * 4u;
    let v = fineWeight(k);
    fine += vec2f(v * unpack2x16float(clean[o + 3u]).y, v * v * bitcast<f32>(clean[cells() * 4u + near(p, 0, k)]));
    let l = vec4f(unpack2x16float(clean[o]), unpack2x16float(clean[o + 1u]));
    e += exp(-f32(k * k) / 6.25) * l.w;
    a += exp(-f32(k * k) / 12.5) * vec4f(l.xyz, 1.0);
    b += select(exp(-f32(k * k) / 2.0), exp(-f32(k * k) / 12.5), C.what == 1u) * vec4f(unpack2x16float(clean[o + 2u]), unpack2x16float(clean[o + 3u]).x, 1.0);
  }
  var y = a.xyz / a.w * b.xyz / b.w;
  let i = id.y * C.width + id.x;
  if (C.what == 1u) { y = min(a.xyz / max(b.xyz, vec3f(1e-9)), vec3f(100.0)); }
  hist[softAt(C.now, i)] = pack10(curve(y));
  // Lo que baila, hacia abajo: si toda la luz ha llegado en una muestra de suerte, sin ella no quedaría nada
  let point = curve(vec3f(fine.x, max(fine.x - sqrt(fine.y), 0.0), 0.0));
  hist[RING * cells() * 9u + C.now * cells() + i] = pack2x16float(vec2f(point.x, point.x - point.y));
  // Lo que baila eso por el ruido que le queda, en la misma curva: su pendiente por lo que baila la luz
  let slope = slopeAt(lum(y));
  let at = cell(C.now, i);
  var shaky = sqrt(e) / a.w * lum(b.xyz) / b.w;
  if (C.what == 1u) { shaky = sqrt(e) / a.w / max(lum(b.xyz) / b.w, 1e-9); }
  hist[at + 1u] = pack2x16float(vec2f(unpack2x16float(hist[at + 1u]).x, min(shaky * slope, 1.0)));
}

/// Marca las siluetas: los píxeles con el canto de algo contra el fondo. De qué es uno de ellos lo dice la suerte de una muestra, y cambia de un fotograma a
/// otro: si con eso se decidiera con quién se junta, unas veces saldría más tapado y otras menos, y el canto temblaría. Entre dos cosas no hace falta: ahí
/// la diferencia está en la luz, y se ve
@compute @workgroup_size(8, 8)
fn rim(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let p = vec2f(id.xy);
  var least = 1.0;
  var most = 0.0;
  for (var k = 0; k < 9; k++) {
    let c = tintAt(cell(C.now, near(p, k % 3 - 1, k / 3 - 1))).w;
    least = min(least, c);
    most = max(most, c);
  }
  let at = cell(C.now, id.y * C.width + id.x);
  // Un vidrio por el que se ve el fondo tapa a medias en todas partes, y no es un canto
  hist[at + 5u] = (hist[at + 5u] & ~RIM) | select(0u, RIM, least < 0.99 && most > 0.01 && ((C.flags & C_SHEER) == 0u || most - least > 0.1));
}

/// ¿Pueden ser lo mismo? El objeto lo dice una sola muestra: en un borde le toca uno u otro
fn likely(a: u32, b: u32) -> bool { return objAt(a) == objAt(b) || ((hist[a + 5u] & hist[b + 5u]) & (4u << 24u)) == 0u; }

/// El movimiento hasta el fotograma de antes: el de antes hasta este, dado la vuelta. Se busca el píxel que viene a parar aquí
@compute @workgroup_size(8, 8)
fn turnBack(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let at = cell(C.now, i);
  let p = vec2f(id.xy);
  var q = p;
  // Sin saber a dónde va este píxel en el de antes, se empieza por el movimiento del mismo sitio
  for (var k = 0; k < 5; k++) {
    if (!inside(q)) { break; }
    let d = unpack2x16float(hist[cell(C.before, cellOf(q)) + 6u]);
    if (d.x >= LOST * 0.9) { break; }
    q = p - d;
  }
  var back = vec2f(LOST);
  if (inside(q)) {
    let from0 = cell(C.before, cellOf(q));
    let d = unpack2x16float(hist[from0 + 6u]);
    if (d.x < LOST * 0.9 && length(q + d - p) < 1.0 && likely(from0, at)) { back = -d; }
  }
  hist[at + 7u] = pack2x16float(back);
}

/// Cuánto se mueve lo que hay en un píxel hasta el fotograma de al lado (el segundo de la ventana). Lo del fondo, lo que gira la cámara
fn driftAt(i: u32, p: vec2f) -> vec2f {
  let at = cell(C.now, i);
  if (objAt(at) != 0u) { return unpack2x16float(hist[at + C.link]); }
  let r = rayAt(0u, p);
  let q = seenAt(1u, r.o + r.d * AWAY, p);
  return select(vec2f(LOST), q.xy - p, q.z > 0.0);
}
/// Marca los píxeles donde se mezclan dos cosas que se mueven distinto: el rastro de algo que pasa por delante. Lo que hay ahí no es de ninguna de las dos
@compute @workgroup_size(8, 8)
fn stir(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let at = cell(C.now, i);
  if (((hist[at + 5u] >> 24u) & 4u) != 0u) { return; }
  let p = vec2f(id.xy);
  let d = driftAt(i, p);
  // Si no se sabe a dónde va este, por los de alrededor
  var one = d;
  var mixed = false;
  for (var k = 0; k < 9 && !mixed; k++) {
    let j = near(p, k % 3 - 1, k / 3 - 1);
    let e = driftAt(j, vec2f(f32(j % C.width), f32(j / C.width)));
    if (e.x >= LOST * 0.9) { continue; }
    if (one.x >= LOST * 0.9) { one = e; }
    mixed = max(abs(e.x - one.x), abs(e.y - one.y)) > 0.3;
  }
  if (mixed) { hist[at + 5u] |= 8u << 24u; }
}

// ------------------------------------------------------------------ juntar

/// Cuánto se mueve lo que hay en un píxel. En una silueta, lo que se mueva lo que está delante: el canto va con ello
fn moveAt(slot: u32, i: u32, link: u32) -> vec2f {
  let at = cell(slot, i);
  var d = unpack2x16float(hist[at + link]);
  if (!rimAt(at)) { return d; }
  let p = vec2f(f32(i % C.width), f32(i / C.width));
  var far = select(bitcast<f32>(hist[at + 4u]) * 0.98, 1e30, d.x >= LOST * 0.9);
  for (var k = 0; k < 9; k++) {
    let a = cell(slot, near(p, k % 3 - 1, k / 3 - 1));
    let e = unpack2x16float(hist[a + link]);
    let f = bitcast<f32>(hist[a + 4u]);
    if (e.x < LOST * 0.9 && f < far) {
      far = f;
      d = e;
    }
  }
  return d;
}
/// Dónde está en otro fotograma lo que se ve aquí, siguiendo la superficie de uno en uno. x ≥ LOST: se ha perdido
fn follow(p: vec2f, a: u32, b: u32) -> vec2f {
  var q = p;
  let ahead = b > a;
  var k = a;
  while (k != b) {
    let link = select(k - 1u, k, ahead);
    if ((C.broken & (1u << link)) != 0u || !inside(q)) { return vec2f(LOST); }
    let d = moveAt(C.slots[k].x, cellOf(q), select(7u, 6u, ahead));
    if (d.x >= LOST * 0.9) { return vec2f(LOST); }
    q += d;
    k = select(k - 1u, k + 1u, ahead);
  }
  return q;
}

/// ¿Sirve ese sitio para juntarlo aquí? De silueta a silueta, sí. En uno limpio no se junta uno por el que está pasando otra cosa, ni al revés. Y donde se mezclan cosas que van juntas (una
/// gota en su cristal) da igual de cuál diga ser cada uno
fn fits(at: u32, q: u32) -> bool {
  if (rimAt(at) && rimAt(q)) { return true; }
  let a = hist[at + 5u] >> 24u;
  let b = hist[q + 5u] >> 24u;
  return (a & 8u) == (b & 8u) && (objAt(q) == objAt(at) || ((a & b & 4u) == 0u && (a & 8u) == 0u));
}
/// Cómo es un sitio: su color y su normal, de media alrededor, y cuánto dibujo tiene (lo que se aparta el color de esa media, frente a ella; y la varianza, sin más), y cuánto tapa
struct Look { tint: vec3f, normal: vec3f, grain: f32, spread: f32, cover: f32 }
fn lookAround(slot: u32, p: vec2f) -> Look {
  var l = Look(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0);
  var sq = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let at = cell(slot, near(p, x, y));
      let t = tintAt(at);
      l.tint += t.xyz;
      l.cover += t.w;
      sq += lum(t.xyz) * lum(t.xyz);
      l.normal += normalAt(at);
    }
  }
  l.tint /= 9.0;
  l.cover /= 9.0;
  l.normal /= 9.0;
  let mean = lum(l.tint);
  l.spread = max(0.0, sq / 9.0 - mean * mean);
  l.grain = sqrt(l.spread) / (mean + FLOOR);
  return l;
}
/// La luz emborronada en un sitio cualquiera. Esta sí se interpola: con el píxel más cercano, una gota que cae medio píxel más allá parecía otra cosa
fn softBetween(slot: u32, q: vec2f, x: i32, y: i32) -> vec3f {
  let b = floor(q);
  let f = q - b;
  let l = mix(unpack10(hist[softAt(slot, near(b, x, y))]), unpack10(hist[softAt(slot, near(b, x, y + 1))]), f.y);
  let r = mix(unpack10(hist[softAt(slot, near(b, x + 1, y))]), unpack10(hist[softAt(slot, near(b, x + 1, y + 1))]), f.y);
  return mix(l, r, f.x);
}
fn fineBetween(slot: u32, q: vec2f) -> vec2f {
  let b = floor(q);
  let f = q - b;
  return mix(mix(fineAt(slot, near(b, 0, 0)), fineAt(slot, near(b, 0, 1)), f.y), mix(fineAt(slot, near(b, 1, 0)), fineAt(slot, near(b, 1, 1)), f.y), f.x);
}
/// De 0 a 1, lo que se parecen dos sitios en la luz emborronada. Se mira tres veces: el dibujo de cerca, punto a punto; la luz de alrededor, de media, que
/// con menos ruido nota cambios pequeños (una lámpara que se enciende al fondo); y el punto mismo, por si es el brillo de una luz en algo curvo, que no va
/// con la superficie ni con lo que hay detrás. Lo que se explica por el ruido no cuenta
fn alike(a: u32, p: vec2f, b: u32, q: vec2f) -> f32 {
  var e = 0.0;
  var wide = vec3f(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let d = unpack10(hist[softAt(a, near(p, 2 * x, 2 * y))]) - softBetween(b, q, 2 * x, 2 * y);
      e += dot(d, d);
      wide += unpack10(hist[softAt(a, near(p, 5 * x, 5 * y))]) - unpack10(hist[softAt(b, near(q, 5 * x, 5 * y))]);
    }
  }
  wide /= 9.0;
  let n = noiseAt(cell(a, near(p, 0, 0)));
  let m = noiseAt(cell(b, near(q, 0, 0)));
  let noise = n * n + m * m;
  let here = fineAt(a, near(p, 0, 0));
  let there = fineBetween(b, q);
  let point = here.x - there.x;
  return exp(-max(0.0, e / 27.0 - NOISY * noise) / (C.h * C.h) - max(0.0, dot(wide, wide) / 3.0 - NOISY * noise / 9.0) / (WIDE * WIDE) - max(0.0, point * point - 9.0 * (here.y * here.y + there.y * there.y)) / (POINT * POINT));
}
const NOISY = 4.0;
const WIDE = 0.005;
const POINT = 0.05;

/// Lo que se mira de un píxel para buscarlo en los demás
struct Me { p: vec2f, slot: u32, at: u32, marks: u32, rim: bool, look: Look, there: vec3f }
fn meAt(p: vec2f) -> Me {
  let slot = C.slots[C.own].x;
  let at = cell(slot, cellOf(p));
  let r = rayAt(C.own, p);
  return Me(p, slot, at, hist[at + 5u] >> 24u, rimAt(at), lookAround(slot, p), r.o + r.d * bitcast<f32>(hist[at + 4u]));
}
fn features(a: Look, m: Me) -> f32 {
  let t = a.tint - m.look.tint;
  let n = a.normal - m.look.normal;
  // En una silueta esas medias bailan solas, según a quién le haya tocado cada muestra
  let free = select(0.0, 1.0, m.rim);
  // Lo que tapa contra el fondo no se ve en la luz: una silueta negra es negro contra nada
  let c = a.cover - m.look.cover;
  let luck = 4.0 * m.look.cover * (1.0 - m.look.cover) / (9.0 * C.samples);
  return exp(-max(0.0, c * c - luck) / 0.01 - max(0.0, dot(t, t) - 3.0 * free * m.look.spread) / 0.04 - max(0.0, dot(n, n) - free * loose(m)) / 0.25);
}
/// Un vidrio por el que se ve el fondo no se nota en la luz si detrás no hay nada que alumbre: hay que mirar lo que tapa, descontando la suerte de cada muestra
fn covers(a: Look, m: Me) -> f32 {
  if ((C.flags & C_SHEER) == 0u) { return 1.0; }
  let c = a.cover - m.look.cover;
  let luck = 2.0 * (a.cover * (1.0 - a.cover) + m.look.cover * (1.0 - m.look.cover)) / (9.0 * C.samples);
  return exp(-max(0.0, c * c - luck) / 5e-4);
}
/// Lo que se aparta la normal de una a otra ahí mismo
fn loose(m: Me) -> f32 { return max(0.0, 1.0 - dot(m.look.normal, m.look.normal)); }
/// Cuánto cambia hacia dónde rebota la mirada en ese punto, al cuadrado: por moverse la cámara o por girar él. En una bola de vidrio el brillo de una luz no
/// va con la superficie, y lo traen tan pocas muestras que por la luz no se nota. En una gota de un par de píxeles, la normal baila sola: eso no cuenta
fn turned(m: Me, k: u32, q: vec2f, look: Look) -> f32 {
  let d = rayAt(C.own, m.p).d - rayAt(k, q).d;
  let n = look.normal - m.look.normal;
  return dot(d, d) + 4.0 * max(0.0, dot(n, n) - loose(m));
}
/// Con cuánto parecido ya no se mira en el mismo píxel, y cuánto más tiene que parecerse para valer. En el vidrio se mira casi siempre: si nada ha cambiado
/// ante la cámara, el reflejo es el mismo, y seguir la superficie lo corre un poco
fn enough(m: Me) -> f32 { return select(0.5, 0.97, (m.marks & 1u) != 0u); }
fn edge(m: Me) -> f32 { return select(BEHIND, 1.0, (m.marks & 1u) != 0u); }
/// Si merece la pena mirar en el mismo píxel: la superficie se ha ido de él, es el canto de algo contra el fondo, o se ve una sola cosa, y entonces `stays` dice
/// si sigue puesta igual. Donde se mezclan varias, lo de al lado de una gota se tomaba por ella; y de lo que no se sabe seguir, como una salpicadura, tampoco
/// se sabe que siga ahí
fn gone(m: Me, s: vec2f) -> bool {
  if (s.x >= LOST * 0.9) { return objAt(m.at) == 0u; }
  return max(abs(s.x - m.p.x), abs(s.y - m.p.y)) > 2.0 || (!m.rim && (m.marks & 4u) != 0u);
}
/// De 0 a 1, si lo que hay en ese mismo píxel está puesto igual frente a la cámara. En un borde se mezclan varias normales, y bailan solas
fn stays(m: Me, k: u32, look: Look) -> f32 {
  // Del suelo no hay normal: en su sitio va la luz que tendría vacío
  if (C.what == 1u) { return 1.0; }
  let a = C.seats[C.own];
  let b = C.seats[k];
  let n = m.look.normal;
  let d = vec3f(dot(n, a.right), dot(n, a.up), dot(n, a.fwd)) - vec3f(dot(look.normal, b.right), dot(look.normal, b.up), dot(look.normal, b.fwd));
  return exp(-4.0 * max(0.0, dot(d, d) - select(loose(m), 0.0, (m.marks & 4u) != 0u && !m.rim)) / TURN);
}
/// Un par de grados
const TURN = 0.0015;
/// Dónde está en otro fotograma lo que se ve en ese píxel (su sitio en la historia), de 0 a 1 cuánto se fía uno, y lo que se aparta del centro del píxel
struct Found { at: u32, w: f32, off: f32 }
fn lookFor(m: Me, k: u32) -> Found {
  let slot = C.slots[k].x;
  var best = Found(0u, 0.0, 0.0);
  // Lo que se parece el primer sitio, para elegir entre los dos. Sin contar lo que se aparta del centro del píxel: si no, cuando el bueno cae a medio
  // píxel ganaba el otro, y lo fino que hay detrás de un cristal se borraba
  var alikeness = 0.0;
  var rank = 0.0;
  let beyond = (m.marks & 2u) != 0u;
  let v = seenAt(k, m.there, m.p);
  // Por la superficie
  let s = follow(m.p, C.own, k);
  if (s.x < LOST * 0.9 && inside(s)) {
    let q = cell(slot, cellOf(s));
    if (fits(m.at, q)) {
      // Lo que no se mueve nada cuenta entero, sin mirar más: si no, lo quieto bailaría
      let still = max(abs(s.x - m.p.x), abs(s.y - m.p.y)) < STILL && (!beyond || max(abs(v.x - m.p.x), abs(v.y - m.p.y)) < STILL);
      var w = alike(m.slot, m.p, slot, s);
      alikeness = w;
      if (C.what == 0u && !still) {
        let look = lookAround(slot, s);
        let same = features(look, m);
        alikeness *= same;
        w *= select(same, exp(-turned(m, k, s, look) / TURN), (m.marks & 1u) != 0u);
      }
      if (C.what == 0u && (C.flags & C_SHEER) != 0u) { w *= covers(lookAround(slot, s), m); }
      best = Found(q, w * centred(m, s), length(s - round(s)));
      rank = select(w, best.w, m.rim);
    }
  }
  // Por lo que se ve a través de un vidrio, en un espejo o al fondo: ahí el punto no está donde se toca, sino más allá
  if (beyond && v.z > 0.0 && inside(v.xy) && !(m.rim && rank > 0.3)) {
    let q = cell(slot, cellOf(v.xy));
    let z = min(abs(bitcast<f32>(hist[q + 4u]) - v.z) / max(v.z, 1e-3), 1.0) / 0.02;
    if ((m.rim && rimAt(q)) || ((hist[q + 5u] >> 24u) & 8u) == (m.marks & 8u)) {
      var w = exp(-z * z) * alike(m.slot, m.p, slot, v.xy);
      if (C.what == 0u) { w *= features(lookAround(slot, v.xy), m); }
      if (w * BEHIND > alikeness) {
        best = Found(q, w * centred(m, v.xy), length(v.xy - round(v.xy)));
        rank = w;
      }
    }
  }
  // En el mismo píxel. Hay cosas que no se mueven del cuadro aunque la superficie sí: la silueta y los brillos de algo redondo que gira, o la sombra del
  // suelo en la vuelta de un plato, donde la luz va con la cámara
  if (rank < enough(m) && (C.what == 1u || gone(m, s))) {
    let q = cell(slot, cellOf(m.p));
    if (objAt(q) == objAt(m.at) || (m.rim && rimAt(q))) {
      var w = alike(m.slot, m.p, slot, m.p);
      if (C.what == 0u) {
        let look = lookAround(slot, m.p);
        w *= features(look, m) * stays(m, k, look);
      }
      if (w > edge(m) * rank) { best = Found(q, w, 0.0); }
    }
  }
  return best;
}
const STILL = 4e-3;
/// Si los dos sitios se parecen casi igual, vale el de detrás: es donde está de verdad lo que se ve. Y el mismo píxel, solo si se parece bastante más
const BEHIND = 1.5;
/// El píxel más cercano puede quedar a medio píxel del sitio. Donde hay dibujo eso lo emborrona, y donde hay poco ruido no hace falta tomar prestado: cuenta
/// menos cuanto más se aparta, por el dibujo que tenga y frente a lo que baila una muestra
fn centred(m: Me, q: vec2f) -> f32 {
  let blur = 0.25 * m.look.grain * length(q - round(q)) / (9.0 * noiseAt(m.at) + 0.003);
  return exp(-0.5 * blur * blur);
}
/// Cuántas veces las muestras normales lleva un sitio
fn loadAt(at: u32) -> f32 { return 1.0 + f32(hist[at + 5u] >> 28u); }

@compute @workgroup_size(8, 8)
fn join(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let m = meAt(vec2f(id.xy));
  // Se suma la luz tal como llegó, sin separarla del color de la superficie: donde se mezclan dos cosas (una gota y lo de detrás), la media de los
  // cocientes por la media de los colores se queda corta, y las gotas se apagaban
  var total = loadAt(m.at);
  var light = total * seenLight(m.at);
  var tint = total * tintAt(m.at);
  // El color, que guía al filtro, apenas tiene ruido: de él se toma solo lo que cae bien centrado, y lo fino sigue nítido
  var crisp = vec4f(tint.xyz, total);
  var normal = total * normalAt(m.at);
  var bare = total * bareAt(m.at);
  // Lo que se ve por ahí del fondo: con los de otros fotogramas, solo donde es lo mismo. El suelo se está quieto; lo que hay delante, no siempre
  let there = tintAt(m.at);
  var through = vec4f(there.xyz, there.w) * total;
  var few = total;
  for (var k = 0u; k < C.count; k++) {
    if (k == C.own) { continue; }
    let f = lookFor(m, k);
    if (!(f.w > 1e-3)) { continue; }
    let w = f.w * loadAt(f.at);
    light += w * seenLight(f.at);
    let c = tintAt(f.at);
    let blur = 25.0 * m.look.grain * f.off;
    tint += w * c;
    crisp += w * exp(-0.5 * blur * blur) * vec4f(c.xyz, 1.0);
    normal += w * normalAt(f.at);
    bare += w * bareAt(f.at);
    if ((C.flags & C_PICKY) != 0u) {
      let v = w * exp(-dot(c - there, c - there) / 0.08);
      through += v * c;
      few += v;
    }
    total += w;
  }
  light /= total;
  tint /= total;
  normal /= total;
  // Con la forma de una película de una sola muestra: la lee el filtro de siempre
  let o = i * FILM_STRIDE;
  let c = light;
  if (C.what == 0u) {
    out[o] = c.x;
    out[o + 1u] = c.y;
    out[o + 2u] = c.z;
    out[o + 3u] = 0.0;
    out[o + 4u] = 0.0;
    out[o + 5u] = 0.0;
    out[o + 6u] = crisp.x / crisp.w;
    out[o + 7u] = crisp.y / crisp.w;
    out[o + 8u] = crisp.z / crisp.w;
    out[o + 9u] = normal.x;
    out[o + 10u] = normal.y;
    out[o + 11u] = normal.z;
    out[o + 13u] = total;
    out[o + 14u] = tint.w;
  } else {
    out[o + 15u] = c.x;
    out[o + 16u] = c.y;
    out[o + 17u] = c.z;
    out[o + 18u] = bare.x / total;
    out[o + 19u] = bare.y / total;
    out[o + 20u] = bare.z / total;
    out[o] = through.x / few;
    out[o + 1u] = through.y / few;
    out[o + 2u] = through.z / few;
    out[o + 3u] = through.w / few;
  }
}

// ------------------------------------------------------------------ a quién le hacen falta más muestras

/// Lo que baila a la vista una muestra, por la luz que hay y su varianza
fn danceOf(l: f32, e: f32) -> f32 { return min(sqrt(e) * C.gain, 4.0 * l * C.gain + 0.05) * slopeAt(l * C.gain); }
/// De 0 a 255. `steps`: los tramos que recorre una muestra suya
fn needOf(dance: f32, before: f32, steps: f32) -> u32 { return u32(clamp(255.0 * 2.0 * dance / sqrt(C.samples * (1.0 + 2.0 * before) * steps / 4.0), 0.0, 255.0)); }
/// ¿Ha cambiado la luz en ese píxel desde el fotograma de antes? Se mira donde se sabe bien qué hay: fuera de las siluetas y con lo mismo en los dos
fn compare(m: Me, k: u32) {
  let slot = C.slots[k].x;
  var s = follow(m.p, C.own, k);
  if ((m.marks & 2u) != 0u) {
    let v = seenAt(k, m.there, m.p);
    s = select(vec2f(LOST), v.xy, v.z > 0.0);
  }
  if (m.rim || !inside(s)) { return; }
  let q = cell(slot, cellOf(s));
  if (rimAt(q) || objAt(q) != objAt(m.at)) { return; }
  atomicAdd(&tally[514], 1u);
  if (alike(m.slot, m.p, slot, s) < 0.1) { atomicAdd(&tally[515], 1u); }
}
/// Lo que necesita cada píxel, de 0 a 255 (en la mesa), y cuántos hay de cada: cuánto bailará su luz a la vista después de juntarla. La ventana son los
/// de antes y él, el último: de los de después todavía no se sabe nada, y se cuenta con otros tantos
@compute @workgroup_size(8, 8)
fn want(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let p = vec2f(id.xy);
  let m = meAt(p);
  var before = 0.0;
  for (var k = 0u; k < C.own; k++) { before += lookFor(m, k).w; }
  if (C.own > 0u) { before *= 3.0 / f32(C.own); } else { before = 3.0; }
  if (C.what == 1u) {
    // El suelo: aquí solo lo que baila su sombra (en la luz emborronada van casi ochenta píxeles). Se cuenta con lo demás
    let shaky = select(0.0, noiseAt(m.at) * sqrt(78.5 * C.samples), tintAt(m.at).w > 0.0);
    clean[i] = needOf(shaky, before, 1.0);
    return;
  }
  if (C.own > 0u) { compare(m, C.own - 1u); }
  if (leftAt(i * FILM_STRIDE).w > 0.0 || ((C.flags & C_SHEER) != 0u && stained(behindAt(i).xyz))) { atomicAdd(&tally[513], 1u); }
  // Lo que baila una muestra, de media alrededor: con cuatro, las de un solo píxel no dicen nada. Y algo más lejos: por donde pasa una salpicadura, al
  // píxel de al lado también le toca, aunque en él no haya caído ninguna
  var l = vec2f(0.0);
  var e = vec2f(0.0);
  for (var k = 0; k < 25; k++) {
    let x = k % 5 - 2;
    let y = k / 5 - 2;
    let j = near(p, x, y);
    let o = j * FILM_STRIDE;
    let S = samplesAt(j);
    let v = lum(vec3f(film[o] + film[o + 3u], film[o + 1u] + film[o + 4u], film[o + 2u] + film[o + 5u])) / S;
    let w = vec2f(select(0.0, 1.0 / 9.0, max(abs(x), abs(y)) < 2), 1.0 / 25.0);
    l += w * v;
    e += w * max(0.0, film[o + 13u] / S - v * v);
  }
  let y = l.x * C.gain;
  var dance = max(danceOf(l.x, e.x), danceOf(l.y, e.y));
  // El canto de algo contra el fondo: baila lo que tapa, y eso no está en la luz
  dance = max(dance, 0.35 * sqrt(max(0.0, m.look.cover * (1.0 - m.look.cover))));
  // En una gota o en el canto de un vaso, unos pocos rayos traen casi toda la luz: que aún no haya salido ninguno no dice que no los haya
  if ((m.marks & 1u) != 0u) { dance = max(dance, 1.5 * y * slopeAt(y)); }
  // Un camino por dentro de una copa cuesta cinco veces más que uno por la pared: se reparte por lo que se gana con cada tramo
  let steps = film[cells() * FILM_STRIDE + i * TOUCH_STRIDE + 5u];
  var need = needOf(dance, before, max(steps / samplesAt(i), 1.0));
  if ((C.flags & C_GROUND) != 0u) { need = max(need, clean[i]); }
  clean[i] = need;
  atomicAdd(&tally[1u + need], 1u);
  atomicAdd(&tally[257u + need], u32(steps));
}
/// Pone en la lista, detrás de lo que ha tocado cada píxel, los que tienen esa necesidad: la lee la cola del trazador
@compute @workgroup_size(8, 8)
fn enlist(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  if (clean[i] < (C.needs & 0xffffu) || clean[i] > (C.needs >> 16u)) { return; }
  out[cells() * (FILM_STRIDE + TOUCH_STRIDE) + atomicAdd(&tally[0], 1u)] = f32(i);
}

// ------------------------------------------------------------------ asentar lo ya limpio

fn cleanCell(slot: u32, i: u32) -> u32 { return (slot * cells() + i) * 2u; }
fn cleanAt(slot: u32, i: u32) -> vec4f {
  let at = cleanCell(slot, i);
  return vec4f(unpack2x16float(clean[at]), unpack2x16float(clean[at + 1u]));
}
/// Guarda lo que ha dejado el filtro (en `film`, tres números por píxel), con lo que tapa cada píxel, que está en `out`
@compute @workgroup_size(8, 8)
fn stow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let at = cleanCell(C.clean, i);
  var c = min(vec3f(film[i * 3u], film[i * 3u + 1u], film[i * 3u + 2u]), vec3f(6e4));
  if (C.what == 1u && (C.flags & C_PICKY) != 0u) {
    let o = i * FILM_STRIDE;
    let v = vec3f(out[o], out[o + 1u], out[o + 2u]);
    c = (1.0 - out[o + 3u] * (1.0 - c)) * select(vec3f(1.0), v / max(lum(v), 1e-6), stained(v));
  }
  clean[at] = pack2x16float(c.xy);
  clean[at + 1u] = pack2x16float(vec2f(c.z, out[i * FILM_STRIDE + select(14u, 18u, C.what == 1u)]));
}

fn cubic(t: f32) -> vec4f {
  let a = t * t;
  let b = a * t;
  return vec4f(-0.5 * b + a - 0.5 * t, 1.5 * b - 2.5 * a + 1.0, -1.5 * b + 2.0 * a + 0.5 * t, 0.5 * b - 0.5 * a);
}
/// La imagen limpia en un sitio cualquiera. Aquí ya no hay ruido: se puede interpolar
fn smoothAt(slot: u32, p: vec2f) -> vec4f {
  let b = floor(p);
  let f = p - b;
  if (f.x == 0.0 && f.y == 0.0) { return cleanAt(slot, near(p, 0, 0)); }
  let wx = cubic(f.x);
  let wy = cubic(f.y);
  var c = vec4f(0.0);
  for (var y = 0; y < 4; y++) {
    var r = vec4f(0.0);
    for (var x = 0; x < 4; x++) { r += wx[x] * cleanAt(slot, near(b, x - 1, y - 1)); }
    c += wy[y] * r;
  }
  return max(c, vec4f(0.0));
}
fn differs(a: u32, p: vec2f, b: u32, q: vec2f) -> f32 {
  var e = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let d = curve(cleanAt(a, near(p, x, y)).xyz * C.gain) - curve(cleanAt(b, near(q, x, y)).xyz * C.gain);
      e += dot(d, d);
    }
  }
  return e / 27.0;
}
/// Lo que pueden apartarse dos sitios ya limpios: lo que haya quedado de ruido, que es más donde había más. Que la luz sea la misma lo dice `alike`
fn smoothing(at: u32) -> f32 { let s = 0.004 + 4.0 * noiseAt(at); return s * s; }
fn kin(a: u32, b: u32) -> bool { return likely(a, b) || (rimAt(a) && rimAt(b)); }
/// La imagen definitiva: cuatro números por píxel (la luz y lo que tapa) en `out`
@compute @workgroup_size(8, 8)
fn settle(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= C.width || id.y >= C.height) { return; }
  let i = id.y * C.width + id.x;
  let p = vec2f(id.xy);
  let m = meAt(p);
  let at = m.at;
  let mine = C.slots[C.own].y;
  var sum = cleanAt(mine, i);
  var total = 1.0;
  for (var k = 0u; k < C.count; k++) {
    if (k == C.own) { continue; }
    let slot = C.slots[k].y;
    var best = 0.0;
    var where0 = p;
    let s = follow(p, C.own, k);
    if (s.x < LOST * 0.9 && inside(s) && kin(at, cell(C.slots[k].x, cellOf(s)))) {
      best = exp(-differs(mine, p, slot, s) / smoothing(at)) * alike(m.slot, p, C.slots[k].x, s);
      if ((m.marks & 1u) != 0u) { best *= exp(-turned(m, k, s, lookAround(C.slots[k].x, s)) / TURN); }
      where0 = s;
    }
    if ((m.marks & 2u) != 0u && !(m.rim && best > 0.3)) {
      let v = seenAt(k, m.there, m.p);
      if (v.z > 0.0 && inside(v.xy)) {
        let w = exp(-differs(mine, p, slot, v.xy) / smoothing(at)) * alike(m.slot, p, C.slots[k].x, v.xy);
        if (w > best) {
          best = w;
          where0 = v.xy;
        }
      }
    }
    if (best < enough(m) && (C.what == 1u || gone(m, s))) {
      let w = exp(-differs(mine, p, slot, p) / smoothing(at)) * alike(m.slot, p, C.slots[k].x, p) * stays(m, k, lookAround(C.slots[k].x, p));
      if (w > edge(m) * best) {
        best = w;
        where0 = p;
      }
    }
    if (C.what == 0u && (C.flags & C_SHEER) != 0u) { best *= covers(lookAround(C.slots[k].x, where0), m); }
    if (!(best > 1e-3)) { continue; }
    sum += best * smoothAt(slot, where0);
    total += best;
  }
  sum /= total;
  let o = i * 4u;
  out[o] = sum.x;
  out[o + 1u] = sum.y;
  out[o + 2u] = sum.z;
  out[o + 3u] = sum.w;
}
