// Quien lleva los caminos en un solo sombreador: cada invocación es un píxel, lanza sus muestras una tras otra y, en cuanto un camino acaba,
// empieza el siguiente sin esperar a los vecinos.

/// Por qué puesto va la cola de píxeles
@group(0) @binding(8) var<storage, read_write> queue: atomic<u32>;

/// Dónde da el rayo del píxel y cómo es la superficie ahí. Calcular la textura de una piel con doce capas cuesta diez veces más que seguir la luz, y casi
/// todo el ruido está en la luz: por eso de cada punto salen `S.split` caminos. Vale para una muestra y las que le siguen, hasta el siguiente múltiplo.
struct Keep { hit: Hit, worn: Worn, aimed: bool, dressed: bool }
var<private> KEEP: Keep;
fn wearing(at: Strike, fresh: bool) -> Worn {
  if (fresh && KEEP.dressed) { return KEEP.worn; }
  var o: Worn;
  if (P.specChain || plain(at.slot)) { o = dress(at); } else { o = Worn(readSurf(at.slot + SLOT_MEAN), at.n); }
  if (fresh) {
    KEEP.worn = o;
    KEEP.dressed = true;
  }
  return o;
}

/// Cuántos pasos da seguidos la luz que pasea por dentro de un sólido antes de dejar paso: más haría esperar a los hilos vecinos
const STROLL = 5u;
/// Un tramo del camino: hasta el siguiente punto, su luz directa y la nueva dirección. false = el camino acaba.
fn step(pixel: u32, sample: u32) -> bool {
  let fresh = P.fresh;
  P.fresh = false;
  if (fresh && KEEP.aimed) { HIT = KEEP.hit; }
  else {
    let end = seek(pixel, sample, STROLL);
    if (end != LANDED) { return end == ROAMING; }
    if (fresh) {
      KEEP.hit = HIT;
      KEEP.aimed = true;
    }
  }
  return land(pixel, sample, fresh);
}
/// Mira los rayos de sombra pendientes
fn settle() {
  for (var i = 0u; i < pending; i++) { shine(Q[i], clearing(Q[i])); }
  pending = 0u;
}

/// El siguiente píxel de la cola, en bloques de 8 × 4 para que los hilos vecinos empiecen por píxeles vecinos. FAR en x = ya no quedan
fn nextPixel() -> vec2u {
  let cols = (T.x1 - T.x0 + 7u) / 8u;
  var at = vec2u(NONE, 0u);
  loop {
    let n = atomicAdd(&queue, 1u);
    if (n >= T.count) { break; }
    if (T.x1 == 0u) {
      let i = listed(T.y0 + n);
      at = vec2u(i % S.width, i / S.width);
      break;
    }
    let b = n >> 5u;
    let x = T.x0 + (b % cols) * 8u + (n & 7u);
    let y = T.y0 + (b / cols) * 4u + ((n >> 3u) & 3u);
    if (x < T.x1 && y < T.y1) {
      at = vec2u(x, y);
      break;
    }
  }
  return at;
}

/// Unos caminos duran dos rebotes y otros, dentro de un helado, doscientos: si cada hilo llevara un píxel y ya está, casi todos esperarían al más
/// lento. Aquí el que acaba coge otro de la cola.
@compute @workgroup_size(32)
fn trace() {
  var at = nextPixel();
  if (at.x == NONE) { return; }
  var i = at.y * S.width + at.x;
  var s = T.s0;
  var bunch = s / S.split;
  SUM = Sum();
  recall(i);
  var pixel = pixelAt(at.x, at.y);
  newPath(at.x, at.y, pixel, bunch);
  var first = P.rd;
  loop {
    if (PASSES || GROUPS) { openCell(i, s); }
    let on = step(pixel, s);
    settle();
    if (reel()) { SUM.steps++; }
    if (on) { continue; }
    count(s, first);
    s++;
    if (s >= T.s1) {
      putDown(i);
      at = nextPixel();
      if (at.x == NONE) { break; }
      i = at.y * S.width + at.x;
      pixel = pixelAt(at.x, at.y);
      recall(i);
      s = T.s0;
      bunch = NONE;
    }
    if (s / S.split != bunch) {
      bunch = s / S.split;
      KEEP.aimed = false;
      KEEP.dressed = false;
    }
    newPath(at.x, at.y, pixel, bunch);
    first = P.rd;
  }
}

/// Para las pruebas: evalúa la superficie en una lista de puntos. En `data`, a partir de s0, 11 palabras por punto
/// (objeto, ranura, posición y normal en espacio de patrón, triángulo, lod, ancho del píxel); escribe 16 números por
/// punto en `film`: los 12 primeros de SURF, el barniz y el gradiente de la altura.
@compute @workgroup_size(32)
fn probe(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.s1) { return; }
  let q = T.s0 + id.x * 11u;
  FOOT = F(q + 10u);
  let slot = data[S.objs + data[q] * OBJ_STRIDE + 32u] + data[q + 1u] * SLOT_STRIDE;
  // La pendiente se mira siempre de cerca; la superficie, como pida el punto
  var s: Surf;
  for (var k = 0u; k < 2u; k++) {
    let v = surfaceAt(slot, F3(q + 2u), F3(q + 5u), data[q + 8u], select(0u, data[q + 9u], k == 0u), select(1e-3, 0.0, k == 0u));
    if (k == 0u) { s = v; }
  }
  let g = GRAD;
  let o = id.x * 16u;
  film[o] = s.color.x;
  film[o + 1u] = s.color.y;
  film[o + 2u] = s.color.z;
  film[o + 3u] = s.metallic;
  film[o + 4u] = s.rough;
  film[o + 5u] = s.emit.x;
  film[o + 6u] = s.emit.y;
  film[o + 7u] = s.emit.z;
  film[o + 8u] = s.opacity;
  film[o + 9u] = s.trans;
  film[o + 10u] = s.ior;
  film[o + 11u] = s.height;
  film[o + 12u] = s.x[X_COAT];
  film[o + 13u] = g.x;
  film[o + 14u] = g.y;
  film[o + 15u] = g.z;
}
