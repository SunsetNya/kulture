// La luz directa: a dónde apuntar desde un punto. Se prueban las luces, el entorno y varios sitios de lo que brilla sin ser una luz (una
// pantalla, la llama de un farol), cada uno con lo que daría ahí, y se echa a suertes entre ellos por lo que da cada uno. Solo el elegido lanza su
// rayo de sombra, con su luz ya calculada. Gemelo de src/render/aim.ts, que explica las cuentas; la lista de lo que brilla, en src/render/glow.ts.

// Cabecera (S.glow; 0 = nada brilla): lo que brilla todo · cuántas piezas · dónde empiezan. Pieza (8 palabras): hasta dónde llega su parte (0 a
// 1) · su copia · el primer triángulo de su forma · su objeto · dónde está su tabla · cuántos triángulos lleva. Tabla: por triángulo, hasta
// dónde llega su parte y qué puesto ocupa en su forma
const SHINER = 8u;

/// Cuántas luces se prueban como mucho, y en cuántos sitios de lo que brilla: en lo que ve la cámara y en los rebotes
fn lightsAt(depth: u32) -> f32 { return select(4.0, 8.0, depth == 0u); }
fn glowsAt(depth: u32) -> u32 { return select(2u, 8u, depth == 0u); }
/// Lo que brilla casi siempre es macizo, y la cara que da la espalda queda detrás de las otras: se prueba, pero se elige menos
const HIDDEN = 0.1;
const GLOW_KEY = 0x5f356495u;

/// Lo que brilla una ranura, de media (`shine` en src/render/glow.ts)
fn shineOf(slot: u32) -> f32 { return lum(F3(slot + SLOT_MEAN + 5u)) * F(slot + SLOT_MEAN + 8u); }

/// El primero cuya parte pasa de `u`, en una lista de `n` cada `stride` palabras
fn findPart(at: u32, stride: u32, n: u32, u: f32) -> u32 {
  var lo = 0u;
  var hi = n - 1u;
  while (lo < hi) {
    let m = (lo + hi) >> 1u;
    if (F(at + m * stride) > u) { hi = m; } else { lo = m + 1u; }
  }
  return lo;
}

/// Una esquina y las dos aristas de un triángulo, en el mundo (como faceAt, pero sin normales)
fn placedTri(i: u32, copy: u32) -> mat3x3f {
  let t = triAt(i);
  if (copy == NONE) { return t; }
  let at = S.copies + copy * COPY_SIZE;
  let m0 = nodes[at + 3u];
  let m1 = nodes[at + 4u];
  let m2 = nodes[at + 5u];
  // Por columnas: así girar es una multiplicación
  var m = transpose(mat3x3f(m0.xyz, m1.xyz, m2.xyz));
  var c = vec3f(nodes[at].w, nodes[at + 1u].w, nodes[at + 2u].w);
  let mark = bitcast<u32>(m2.w);
  if (MOTION && (mark >> 1u) != 0u) {
    let w = poseAt(mark >> 1u);
    m = transpose(mat3x3f(w.m0, w.m1, w.m2));
    c = w.c;
  }
  let e1 = m * t[1];
  let e2 = m * t[2];
  if ((mark & 1u) != 0u) { return mat3x3f(m * t[0] + c, e2, e1); }
  return mat3x3f(m * t[0] + c, e1, e2);
}

/// El punto desde el que se apunta: sitio, normal, cara, marco y hacia dónde se mira en él
struct Spot { p: vec3f, n: vec3f, face: vec3f, x: vec3f, y: vec3f, w: vec3f, thr: vec3f }
/// A dónde: la luz que llega si nada la tapa y qué sombra pide (ver Shade). `side`: de qué lado de la cara sale. `sent`: en una imagen por partes, lo que devuelve ahí el material
struct Aim { dir: vec3f, far: f32, light: vec3f, side: f32, kind: u32, sum: f32, won: f32, luck: f32, sent: vec3f }

/// Lo que dé menos no cuenta. Al redondear, la suerte se queda a veces en cero justo, y entonces gana el último que dé algo, por poco que sea: con
/// tan poco, partir la suma por lo suyo se sale de lo que cabe en un número y el píxel queda infinito
const FAINT = 1e-30;
/// Qué rayos no ven lo que se prueba ahora: sin los mates, solo se nota en el brillo; sin los reflejos, en todo menos en él
var<private> HUSH: u32 = 0u;
/// Prueba un sitio: `rad` es lo que da por su lado, ya dividido por lo raro que es probarlo; `density`, para el reparto con el rebote (0: solo se
/// llega apuntando). Se queda con él con probabilidad lo suyo entre lo que va sumado: el mismo número al azar vale para todos
fn tryOne(a: ptr<function, Aim>, q: ptr<function, Spot>, b: ptr<function, Bsdf>, dir: vec3f, dist: f32, rad: vec3f, density: f32, liked: f32, kind: u32) {
  let li = vec3f(dot(dir, (*q).x), dot(dir, (*q).y), dot(dir, (*q).n));
  let side = dot(dir, (*q).face);
  // Por delante, o por detrás si es una lámina que deja pasar la luz
  if (!((li.z > 1e-6 && side > 0.0) || (li.z < -1e-6 && side < 0.0 && ((*b).pBack > 0.0 || (*b).strand > 0.0)))) { return; }
  if ((S.flags & F_FLOOR) != 0u && dir.z < -1e-9 && (*q).p.z > S.floorZ && (S.floorZ - (*q).p.z) / dir.z < dist) { return; }
  var ev = evalBsdf(*b, (*q).w, li);
  let sent = ev.xyz;
  if (PICKY && (HUSH & ((1u << RAY_DIFFUSE) | (1u << RAY_REFLECTION))) != 0u) {
    let gloss = min(glossOf(*b, (*q).w, li) * (1.0 - (*b).glass), ev.xyz);
    ev = vec4f(select(ev.xyz - gloss, vec3f(0.0), (HUSH & (1u << RAY_DIFFUSE)) != 0u) + select(gloss, vec3f(0.0), (HUSH & (1u << RAY_REFLECTION)) != 0u), ev.w);
  }
  let light = (*q).thr * ev.xyz * rad * select(1.0, power2(density, ev.w), density > 0.0);
  let give = lum(light) * liked;
  if (!(give > FAINT) || !finite(give)) { return; }
  let sum = (*a).sum + give;
  let luck = (*a).luck * sum;
  (*a).sum = sum;
  if (luck < give) {
    (*a).luck = luck / give;
    (*a).won = give;
    (*a).dir = dir;
    (*a).far = dist;
    (*a).light = light;
    (*a).side = side;
    (*a).kind = kind;
    if (PASSES) { (*a).sent = sent; }
  } else { (*a).luck = (luck - give) / max(sum - give, 1e-30); }
}

/// La probabilidad de que una luz esté entre las que se prueban en un punto donde hacen falta `gain` por cada parte de lo que aporta
fn chanceOf(weight: f32, gain: f32) -> f32 { return min(1.0, weight * gain); }
/// Todas tienen la suya entera
const SURE = 1e30;

fn aimFrom(q: ptr<function, Spot>, b: ptr<function, Bsdf>, depth: u32, pixel: u32, sample: u32) -> Aim {
  let p = (*q).p;
  let n = S.nLights;
  let dim = depth * DIM_PER_BOUNCE;
  let key = pixel ^ GLOW_KEY;
  var a: Aim;
  a.luck = sample1D(pixel, sample, DIM_LIGHT_PICK + dim);
  // ---- las luces y el entorno
  let most = lightsAt(depth);
  let crowd = f32(n) + select(0.0, 1.0, S.envWeight > 0.0) > most;
  P.prev = p;
  P.prevGain = SURE;
  var along = 0.0;
  if (crowd) {
    // Si no caben todas, se cogen a intervalos iguales: las que más dan entran siempre
    var total = S.envWeight;
    for (var i = 0u; i < n; i++) { total += lightWeight(i, p); }
    P.prevGain = most / max(total, 1e-30);
    along = sample1D(key, sample, DIM_HASH + depth);
  }
  // ---- lo que brilla sin ser una luz
  var M = 0u;
  P.lamps = 0.0;
  if (S.glow != 0u) {
    M = glowsAt(depth);
    P.lamps = f32(M) / F(S.glow);
  }
  if (!((*q).w.z > 0.0)) { return a; }
  let u = sample2D(pixel, sample, DIM_LIGHT + dim);
  var g = vec2f(0.0);
  var g0 = 0.0;
  if (M > 0u) {
    g = sample2D(key, sample, depth);
    g0 = sample1D(key, sample, depth);
  }
  // Primero las luces, luego el entorno y luego lo demás, en una sola vuelta: el material se mira en un solo sitio del sombreador
  for (var i = 0u; i <= n + M; i++) {
    var dir: vec3f;
    var dist: f32;
    var rad: vec3f;
    var density: f32;
    var liked = 1.0;
    var kind = 0u;
    if (i <= n) {
      var weight = S.envWeight;
      if (i < n) { weight = lightWeight(i, p); }
      if (!(weight > 0.0) || (i < n && !P.chosen && picky(i))) { continue; }
      let c = chanceOf(weight, P.prevGain);
      let was = floor(along);
      along += c;
      if (floor(along) == was) { continue; }
      // Cada una, con su propio punto
      let v = fract(u + f32(i) * vec2f(0.7548776662, 0.5698402910));
      var l: LightSample;
      if (i == n) { l = sampleEnv(v); } else { l = sampleLight(i, p, v); }
      if (!l.ok) { continue; }
      dir = l.dir;
      dist = l.dist * (1.0 - 1e-5);
      density = l.pdf * c;
      rad = l.rad / select(c, density, l.pdf > 0.0);
      kind = shades(i) | solidly(l.pdf);
      if (PICKY) { HUSH = select(0u, dimmed(min(i, max(n, 1u) - 1u)), i < n); }
    } else {
      let j = i - n - 1u;
      let r = (g0 + f32(j)) / f32(M);
      let base = data[S.glow + 2u];
      let at = base + findPart(base, SHINER, data[S.glow + 1u], r) * SHINER;
      var low = 0.0;
      if (at > base) { low = F(at - SHINER); }
      let part = F(at) - low;
      let table = data[at + 4u];
      let t = findPart(table, 2u, data[at + 5u], min((r - low) / part, 0.99999994));
      var from0 = 0.0;
      if (t > 0u) { from0 = F(table + t * 2u - 2u); }
      let tri = data[at + 2u] + data[table + t * 2u + 1u];
      let T = placedTri(tri, data[at + 1u]);
      // Un punto cualquiera del triángulo
      let v = fract(g + f32(j) * vec2f(0.7548776662, 0.5698402910));
      let s = sqrt(v.x);
      let d = T[0] + s * (1.0 - v.y) * T[1] + s * v.y * T[2] - p;
      let c = cross(T[1], T[2]);
      let area2 = length(c);
      let d2 = dot(d, d);
      dist = sqrt(d2);
      if (!(dist > 1e-6) || !(area2 > 0.0)) { continue; }
      dir = d / dist;
      let lean = dot(dir, c) / area2;
      if (!(abs(lean) > 1e-6)) { continue; }
      dist *= 1.0 - 1e-4;
      let slot = slotOf((markAt(tri) & 0xffff0000u) | data[at + 3u]);
      if (PICKY) { HUSH = (traitsOf(data[at + 3u]) >> T_HIDE) & 63u; }
      let pdf = part * (F(table + t * 2u) - from0) * 2.0 * d2 / (area2 * abs(lean));
      rad = F3(slot + SLOT_MEAN + 5u) * (F(slot + SLOT_MEAN + 8u) / (pdf * f32(M)));
      density = shineOf(slot) * P.lamps * d2 / abs(lean);
      liked = select(HIDDEN, 1.0, lean < 0.0);
      kind = tagged(thingGroup(data[at + 3u])) | select(0u, SH_SOLID, (S.flags & F_CAUSTICS) != 0u);
    }
    tryOne(&a, q, b, dir, dist, rad, density, liked, kind);
  }
  return a;
}

/// A algo que brilla se puede llegar apuntando o rebotando: la parte que le toca al rebote. `d`: lo recorrido desde él; `lean`: cómo de cara
fn glowShare(slot: u32, d: f32, lean: f32) -> f32 {
  if (!(P.lamps > 0.0) || P.lastDelta) { return 1.0; }
  return power2(P.lastPdf, shineOf(slot) * P.lamps * d * d / max(abs(lean), 1e-6));
}
