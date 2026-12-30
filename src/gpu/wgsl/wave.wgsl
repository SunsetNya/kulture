// Quien lleva los caminos por oleadas: cada tarea en su sombreador, pequeño, y todos los caminos a la vez en la memoria de la tarjeta. En una
// tarjeta los hilos van de la mano: en un solo sombreador grande, los que no tienen nada que hacer esperan a los que sí, y hasta el código que no
// se ejecuta los frena. Aquí cada tarea la hacen solo los que la necesitan, sacados de una lista.
//
// Una vuelta: `birth` (caminos nuevos en los puestos libres, cuando ya son muchos) · `near` (dónde da cada rayo) · `peek` (a quién le hace falta la
// textura) · `paint` (la textura) · `turn` (la luz y por dónde sigue) · `shadow` (los rayos de sombra) · `retire` (los que han acabado suman lo suyo y
// dejan libre su puesto). Entre medias, los `tally` pasan lo que mide cada lista a los tamaños de las órdenes siguientes. Todas las vueltas son iguales:
// se encargan varias de una vez. Antes de la primera, `clear`; detrás de la última, `settle` lleva lo sumado a la película.
//
// Los caminos nuevos salen todos a la vez y no según se libera cada puesto: los vecinos dan entonces en el mismo objeto, con el mismo material, y los
// hilos de la tarjeta, que van de treinta y dos en treinta y dos, hacen lo mismo a la vez. De uno en uno, la textura y la luz tardan el doble.
//
// T: x0 = puestos que hay (N) · y0..y1 = filas de la imagen (en una lista, x1 = 0: por dónde empieza y, si cada píxel va en varios puestos, cuántos píxeles son) · s0..s1 = muestras · count = puestos de este encargo

@group(0) @binding(9) var<storage, read_write> paths: array<vec4f>;
@group(0) @binding(10) var<storage, read_write> lists: array<u32>;
@group(0) @binding(11) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(12) var<storage, read_write> sizes: array<u32>;
@group(0) @binding(13) var<storage, read_write> painted: array<vec4f>;

// `lists` son cinco, de N puestos: los caminos de esta vuelta y los de la siguiente (que se turnan), los que piden sombra, los que piden textura y los
// que han acabado. Aquí, lo que mide cada una, y en cuál de las dos primeras están los de esta vuelta (0 o N)
const C_NOW = 0u;
const C_NEXT = 1u;
const C_SHADOW = 2u;
const C_PAINT = 3u;
const C_DONE = 4u;
const C_BASE = 5u;
/// Vueltas dadas, muestras que faltan por empezar, y caminos que seguían vivos antes de los nuevos
const C_TURNS = 6u;
const C_LEFT = 7u;
const C_HELD = 8u;
/// Con menos caminos vivos que esta parte de los puestos, salen los nuevos
override SHARE: f32 = 0.4;

// Un camino, repartido en vectores de N en N. Los de `murky` solo se leen y se escriben si pasa por dentro de algo
const E_RO = 0u; // w: rebotes | rejillas << 8 | banderas << 16
const E_RD = 1u; // w: lastPdf
const E_THR = 2u; // w: travelled
const E_PREV = 3u; // w: prevGain
const E_RAD = 4u; // w: cov
const E_HIT = 5u; // t, u, v, triángulo
const E_MISC = 6u; // through · copia tocada · muestra · tramos de aire | choques << 16
const E_ALB = 7u; // w: dep
const E_NRM = 8u; // w: obj
const E_SHADE = 9u; // tres por rayo de sombra: ro, far · rd, kind · light, por qué número al azar va
const E_SIGMA = 12u; // w: wave
const E_WET = 13u;
const E_IN = 14u; // sólido | líquido << 16 · solidIor · liquidIor · pasos | entrada << 16
const E_MT = 15u; // w: inside
const E_MS = 16u;
const E_FIRST = 17u; // w: lamps
// Lo que llevan sumado las muestras del píxel: colA, lum2 · colB, alpha · alb, dep · nrm, obj (−1: no se sabe)
const E_SUM = 18u;
// Y lo que solo hace falta a veces, detrás, sin dejar hueco si no está (PATH en src/gpu/waves.ts)
const E_NOW = 22u; // en un vídeo que se limpia con los de alrededor: lo que ha tocado el camino (triángulo · sitio · marca) · vueltas del puesto
const E_TOUCH = 23u; // y lo que ha tocado el píxel, igual · muestras en ese objeto | muestras hechas << 16
const E_FAR = 24u; // y a qué distancia, y cuántas coinciden · 1 si se ha sabido en esta tanda
fn eLit() -> u32 { return 22u + select(0u, 3u, reel()); } // con suelo invisible: lit · open · lo que llevan sumado
fn eBack() -> u32 { return eLit() + select(0u, 4u, (S.flags & F_LIT) != 0u); } // si el fondo se guarda en la película
fn eSeen() -> u32 { return eBack() + select(0u, 1u, (S.flags & F_BACK) != 0u); } // si hay algo que no todos ven: lo que se ve del fondo, el de este camino y lo sumado
fn eShade2() -> u32 { return eSeen() + select(0u, 2u, PICKY); } // con aire, o por partes: el segundo rayo de sombra (y detrás, por partes, el tercero y lo de wave-passes.wgsl)

const B_GROUND = 1u;
const B_DELTA = 2u;
const B_SPEC = 4u;
const B_ROUGH = 8u;
const B_COVERED = 16u;
const B_AOV = 32u;
const B_LEFT = 64u;
const B_FRESH = 128u;
const B_MURKY = 256u;
/// Puesto libre: la muestra que dice E_MISC es la que toca empezar
const B_IDLE = 512u;
const B_CROSSED = 1024u;
const B_CHOSEN = 2048u;
/// Este va con las rejillas, que son dieciséis como mucho
const B_SHEER = 0x8000u;

fn slotAt(field: u32, i: u32) -> u32 { return field * T.x0 + i; }

/// De quién es un puesto: van en bloques de 8 × 4 píxeles, para que los vecinos hagan cosas parecidas
struct Who { x: u32, y: u32, i: u32, pixel: u32, on: bool }
fn whoIs(n: u32) -> Who {
  if (T.x1 == 0u) {
    let i = listed(T.y0 + rankOf(n));
    return Who(i % S.width, i / S.width, i, pixelAt(i % S.width, i / S.width), n < T.count);
  }
  let cols = (S.width + 7u) / 8u;
  let b = n >> 5u;
  let x = (b % cols) * 8u + (n & 7u);
  let y = T.y0 + (b / cols) * 4u + ((n >> 3u) & 3u);
  let i = y * S.width + x;
  return Who(x, y, i, pixelAt(x, y), x < S.width && y < T.y1);
}

/// Desde qué muestra y hasta cuál le tocan a un puesto. En la lista de los que piden más, a cada uno las suyas: las rondas que tenga, repartidas entre las partes
fn shift(n: u32) -> vec2u {
  if (T.x1 != 0u) { return vec2u(T.s0, T.s1); }
  var rounds = 0u;
  for (var k = 0u; k < 8u; k++) { rounds += select(0u, 1u, T.y0 + rankOf(n) < MOMENTS.crowds[k >> 2u][k & 3u]); }
  let all = rounds * (T.s1 - T.s0);
  let own = T.s0 + vec2u(all * MOMENTS.part, all * (MOMENTS.part + 1u)) / MOMENTS.parts;
  if (T.y1 == 0u) { return own; }
  // Pocos píxeles con muchas muestras cada uno: van repartidas entre varios puestos, en grupos enteros de los que salen del mismo punto
  let bunches = (own.y - own.x + S.split - 1u) / S.split;
  let k = n / T.y1;
  return min(vec2u(own.y), own.x + vec2u(bunches * k, bunches * (k + 1u)) / copies() * S.split);
}
/// Qué píxel de la lista le toca a un puesto
fn rankOf(n: u32) -> u32 { return select(n, n % max(T.y1, 1u), T.y1 != 0u); }
/// En cuántos puestos va cada uno
fn copies() -> u32 { return max(1u, T.count / max(T.y1, 1u)); }
fn packPlace(uv: vec2f) -> f32 {
  let q = vec2u(clamp(uv, vec2f(0.0), vec2f(1.0)) * 4095.0 + 0.5);
  return bitcast<f32>((q.x << 12u) | q.y);
}
fn touchAt(v: vec4f) -> Touch {
  let uv = bitcast<u32>(v.y);
  return Touch(bitcast<u32>(v.x), vec2f(f32(uv >> 12u), f32(uv & 4095u)) / 4095.0, bitcast<u32>(v.z));
}
fn marksOf() -> u32 {
  let murky = P.inside != 0u || P.solid != 0u || P.liquid != 0u || P.wave != 0.0 || maxc(P.sigma) > 0.0;
  return P.depth | select(0u, P.world << 5u, PICKY) | select(0u, (min(SPLIT.events, 2u) & 1u) << 7u | (min(SPLIT.events, 2u) >> 1u) << 31u, PASSES) | (P.passes << 8u) | select(0u, P.ray << 28u, PICKY) | select(0u, B_SHEER, PICKY && P.sheer) | (select(0u, B_GROUND, P.ground) | select(0u, B_DELTA, P.lastDelta) | select(0u, B_SPEC, P.specChain) | select(0u, B_ROUGH, P.roughened)
    | select(0u, B_COVERED, P.covered) | select(0u, B_AOV, P.aovDone) | select(0u, B_LEFT, P.left) | select(0u, B_FRESH, P.fresh) | select(0u, B_MURKY, murky) | select(0u, B_CROSSED, P.crossed) | select(0u, B_CHOSEN, P.chosen)) << 16u;
}
fn save(i: u32, sample: u32) {
  let marks = marksOf();
  paths[slotAt(E_RO, i)] = vec4f(P.ro, bitcast<f32>(marks));
  paths[slotAt(E_RD, i)] = vec4f(P.rd, P.lastPdf);
  paths[slotAt(E_THR, i)] = vec4f(P.thr, P.travelled);
  paths[slotAt(E_PREV, i)] = vec4f(P.prev, P.prevGain);
  paths[slotAt(E_FIRST, i)] = vec4f(P.first, P.lamps);
  paths[slotAt(E_MISC, i)] = vec4f(P.through, 0.0, bitcast<f32>(sample), bitcast<f32>(P.segment | (P.hops << 16u)));
  if (((marks >> 16u) & B_MURKY) != 0u) { saveInside(i); }
}
fn saveInside(i: u32) {
  paths[slotAt(E_SIGMA, i)] = vec4f(P.sigma, P.wave);
  paths[slotAt(E_WET, i)] = vec4f(P.wet, P.murk);
  paths[slotAt(E_IN, i)] = vec4f(bitcast<f32>(P.solid | (P.liquid << 16u)), P.solidIor, P.liquidIor, bitcast<f32>(P.walk | (P.entered << 16u)));
  paths[slotAt(E_MT, i)] = vec4f(P.mt, bitcast<f32>(P.inside));
  paths[slotAt(E_MS, i)] = vec4f(P.ms, f32(P.folds));
}
fn loadInside(i: u32) {
  let a = paths[slotAt(E_SIGMA, i)];
  let c = paths[slotAt(E_IN, i)];
  let d = paths[slotAt(E_MT, i)];
  P.sigma = a.xyz;
  P.wave = a.w;
  let b = paths[slotAt(E_WET, i)];
  P.wet = b.xyz;
  P.murk = b.w;
  P.solid = bitcast<u32>(c.x) & 0xffffu;
  P.liquid = bitcast<u32>(c.x) >> 16u;
  P.solidIor = c.y;
  P.liquidIor = c.z;
  P.walk = bitcast<u32>(c.w) & 0xffffu;
  P.entered = bitcast<u32>(c.w) >> 16u;
  P.mt = d.xyz;
  P.inside = bitcast<u32>(d.w);
  let e = paths[slotAt(E_MS, i)];
  P.ms = e.xyz;
  P.folds = u32(e.w);
}
/// El rayo del camino, por dónde va y, si pasa por dentro de algo, qué
fn loadRay(i: u32) {
  let a = paths[slotAt(E_RO, i)];
  let b = paths[slotAt(E_RD, i)];
  let c = paths[slotAt(E_THR, i)];
  let marks = bitcast<u32>(a.w);
  let on = (marks >> 16u) & 0xfffu;
  P.ro = a.xyz;
  P.rd = b.xyz;
  P.lastPdf = b.w;
  P.thr = c.xyz;
  P.travelled = c.w;
  P.depth = marks & 31u;
  if (PICKY) {
    P.world = (marks >> 5u) & 3u;
    P.ray = (marks >> 28u) & 7u;
    P.sheer = (marks & B_SHEER) != 0u;
  }
  // Por cuántos sitios ha pasado su luz: ninguno, uno o más
  if (PASSES) { SPLIT.events = ((marks >> 7u) & 1u) | ((marks >> 30u) & 2u); }
  P.passes = (marks >> 8u) & 127u;
  P.ground = (on & B_GROUND) != 0u;
  P.lastDelta = (on & B_DELTA) != 0u;
  P.specChain = (on & B_SPEC) != 0u;
  P.roughened = (on & B_ROUGH) != 0u;
  P.covered = (on & B_COVERED) != 0u;
  P.aovDone = (on & B_AOV) != 0u;
  P.left = (on & B_LEFT) != 0u;
  P.fresh = (on & B_FRESH) != 0u;
  P.crossed = (on & B_CROSSED) != 0u;
  P.chosen = (on & B_CHOSEN) != 0u;
  P.solidIor = 1.0;
  P.liquidIor = 1.0;
  if ((on & B_MURKY) != 0u) { loadInside(i); }
}
fn loadHit(i: u32) {
  let h = paths[slotAt(E_HIT, i)];
  HIT = Hit(h.x, h.y, h.z, bitcast<u32>(h.w), bitcast<u32>(paths[slotAt(E_MISC, i)].y));
}
fn sampleAt(i: u32) -> u32 { return bitcast<u32>(paths[slotAt(E_MISC, i)].z); }
fn setTime(w: Who, sample: u32) {
  if (MOTION) { TIME = instantOf(w.pixel, sample / S.split); }
}

// ---- la superficie ya mirada: diez vectores por puesto. Con varias muestras por punto (S.split), detrás va otro juego, el del rayo del píxel, y
// detrás dónde da ese rayo
const WORN = 10u;
/// ¿Es la que abre un grupo de muestras que salen del mismo punto?
fn leads(s: u32) -> bool { return s % S.split == 0u || s == T.s0; }
fn keptAt(i: u32) -> u32 { return T.x0 * WORN * 2u + i * 2u; }
fn wornAt(i: u32, fresh: bool) -> u32 { return (i + select(0u, T.x0, fresh && S.split > 1u)) * WORN; }
fn put(o: u32, w: Worn) {
  let s = w.s;
  painted[o] = vec4f(s.color, s.metallic);
  painted[o + 1u] = vec4f(s.emit, s.rough);
  painted[o + 2u] = vec4f(s.opacity, s.trans, s.ior, select(0.0, 1.0, s.ext));
  painted[o + 3u] = vec4f(w.n, s.height);
  if (s.ext) {
    painted[o + 4u] = vec4f(s.x[0], s.x[1], s.x[2], s.x[3]);
    painted[o + 5u] = vec4f(s.x[4], s.x[5], s.x[6], s.grain);
    painted[o + 6u] = vec4f(s.sheen, s.sheenRough);
    painted[o + 7u] = vec4f(s.radius, s.difRough);
    painted[o + 8u] = vec4f(s.sigma, s.aniso);
    painted[o + 9u] = vec4f(s.filmIor, s.split, 0.0, 0.0);
  }
}
fn take(o: u32) -> Worn {
  var s: Surf;
  let a = painted[o];
  let b = painted[o + 1u];
  let c = painted[o + 2u];
  let d = painted[o + 3u];
  s.color = a.xyz;
  s.metallic = a.w;
  s.emit = b.xyz;
  s.rough = b.w;
  s.opacity = c.x;
  s.trans = c.y;
  s.ior = c.z;
  s.height = d.w;
  s.ext = c.w > 0.5;
  if (s.ext) {
    let e = painted[o + 4u];
    let f = painted[o + 5u];
    let g = painted[o + 6u];
    let h = painted[o + 7u];
    let j = painted[o + 8u];
    let k = painted[o + 9u];
    s.x[0] = e.x;
    s.x[1] = e.y;
    s.x[2] = e.z;
    s.x[3] = e.w;
    s.x[4] = f.x;
    s.x[5] = f.y;
    s.x[6] = f.z;
    s.grain = f.w;
    s.sheen = g.xyz;
    s.sheenRough = g.w;
    s.radius = h.xyz;
    s.difRough = h.w;
    s.sigma = j.xyz;
    s.aniso = j.w;
    s.filmIor = k.x;
    s.split = k.y;
  }
  return Worn(s, d.xyz);
}
/// El puesto del que se ocupa este hilo
var<private> SEAT: u32;
fn wearing(at: Strike, fresh: bool) -> Worn {
  if (plain(at.slot)) { return Worn(readSurf(at.slot), at.n); }
  if (P.specChain) { return take(wornAt(SEAT, fresh)); }
  return Worn(readSurf(at.slot + SLOT_MEAN), at.n);
}

// ---- las tareas

@compute @workgroup_size(32)
fn clear(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.count) { return; }
  let i = id.x;
  // Los que caen fuera de la imagen no empiezan nunca
  let who = whoIs(i);
  let due = shift(i);
  let s = select(due.y, due.x, who.on);
  paths[slotAt(E_RO, i)] = vec4f(0.0, 0.0, 0.0, bitcast<f32>(B_IDLE << 16u));
  paths[slotAt(E_MISC, i)] = vec4f(0.0, 0.0, bitcast<f32>(s), 0.0);
  for (var k = 0u; k < 3u; k++) { paths[slotAt(E_SUM + k, i)] = vec4f(0.0); }
  paths[slotAt(E_SUM + 3u, i)] = vec4f(0.0, 0.0, 0.0, -1.0);
  if ((S.flags & F_LIT) != 0u) {
    paths[slotAt(eLit() + 2u, i)] = vec4f(0.0);
    paths[slotAt(eLit() + 3u, i)] = vec4f(0.0);
  }
  if ((S.flags & F_BACK) != 0u) { paths[slotAt(eBack(), i)] = vec4f(0.0); }
  if (PICKY) { paths[slotAt(eSeen() + 1u, i)] = vec4f(0.0); }
  if (reel() && who.on) {
    recall(who.i);
    paths[slotAt(E_SUM + 3u, i)].w = f32(SUM.obj);
    paths[slotAt(E_NOW, i)] = vec4f(0.0);
    paths[slotAt(E_TOUCH, i)] = vec4f(0.0);
    paths[slotAt(E_FAR, i)] = vec4f(SUM.far, SUM.votes, 0.0, 0.0);
  }
}
/// Caminos nuevos en todos los puestos libres a los que les queden muestras
@compute @workgroup_size(32)
fn birth(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= T.count || ((bitcast<u32>(paths[slotAt(E_RO, i)].w) >> 16u) & B_IDLE) == 0u) { return; }
  let s = sampleAt(i);
  if (s >= shift(i).y) { return; }
  let w = whoIs(i);
  newPath(w.x, w.y, w.pixel, s / S.split);
  save(i, s);
  paths[slotAt(E_RAD, i)] = vec4f(0.0);
  paths[slotAt(E_ALB, i)] = vec4f(0.0);
  paths[slotAt(E_NRM, i)] = vec4f(0.0);
  if ((S.flags & F_LIT) != 0u) {
    paths[slotAt(eLit(), i)] = vec4f(0.0);
    paths[slotAt(eLit() + 1u, i)] = vec4f(0.0);
  }
  if (PICKY) { paths[slotAt(eSeen(), i)] = vec4f(0.0); }
  lists[atomicLoad(&counts[C_BASE]) + atomicAdd(&counts[C_NOW], 1u)] = i;
}

/// Dónde da cada rayo. La luz que pasea por dentro de un sólido lo hace aquí de una vez, hasta que sale o se pierde
@compute @workgroup_size(32)
fn near(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_NOW])) { return; }
  let i = lists[atomicLoad(&counts[C_BASE]) + id.x];
  let w = whoIs(i);
  let s = sampleAt(i);
  setTime(w, s);
  loadRay(i);
  let shared_ = S.split > 1u && P.fresh;
  if (shared_ && !leads(s)) {
    // Sale del mismo punto que la muestra de antes: ya se sabe dónde da
    paths[slotAt(E_HIT, i)] = painted[keptAt(i)];
    paths[slotAt(E_MISC, i)].y = painted[keptAt(i) + 1u].x;
    return;
  }
  let inside = P.inside != 0u;
  var hops = 0u;
  if (P.murk > 0.0) {
    hops = bitcast<u32>(paths[slotAt(E_MISC, i)].w);
    P.segment = hops & 0xffffu;
    hops = hops >> 16u;
    P.hops = hops;
  }
  let opening = PASSES && opens();
  if (PASSES && P.murk > 0.0) { loadParts(i); }
  if (seek(w.pixel, s, 1000u) != LANDED) {
    HIT.tri = NONE;
    P.thr = vec3f(0.0);
  }
  if (inside) {
    paths[slotAt(E_RO, i)] = vec4f(P.ro, paths[slotAt(E_RO, i)].w);
    paths[slotAt(E_RD, i)] = vec4f(P.rd, P.lastPdf);
    paths[slotAt(E_THR, i)] = vec4f(P.thr, P.travelled);
    paths[slotAt(E_IN, i)].w = bitcast<f32>(P.walk | (P.entered << 16u));
  } else if (P.murk > 0.0 && P.hops != hops) {
    paths[slotAt(E_RO, i)] = vec4f(P.ro, bitcast<f32>(marksOf()));
    paths[slotAt(E_RD, i)] = vec4f(P.rd, 0.0);
    paths[slotAt(E_THR, i)] = vec4f(P.thr, P.travelled);
    paths[slotAt(E_IN, i)].w = bitcast<f32>(P.walk | (P.entered << 16u));
    paths[slotAt(E_FIRST, i)].w = 0.0;
    paths[slotAt(E_MISC, i)].x = 0.0;
    if (PASSES) { saveParts(i, opening); }
    paths[slotAt(E_MISC, i)].w = bitcast<f32>(P.segment | (P.hops << 16u));
  }
  let h = vec4f(HIT.t, HIT.u, HIT.v, bitcast<f32>(HIT.tri));
  paths[slotAt(E_HIT, i)] = h;
  paths[slotAt(E_MISC, i)].y = bitcast<f32>(HIT.copy);
  if (shared_) {
    painted[keptAt(i)] = h;
    painted[keptAt(i) + 1u] = vec4f(bitcast<f32>(HIT.copy), 0.0, 0.0, 0.0);
  }
}

/// ¿Hace falta mirar su textura? Solo en lo que ve la cámara (y tras espejos), y si no es lisa
@compute @workgroup_size(32)
fn peek(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_NOW])) { return; }
  let i = lists[atomicLoad(&counts[C_BASE]) + id.x];
  let on = bitcast<u32>(paths[slotAt(E_RO, i)].w) >> 16u;
  if ((on & B_SPEC) == 0u) { return; }
  loadHit(i);
  if (HIT.tri == NONE || plain(slotOf(wordOf(HIT)))) { return; }
  if (S.split > 1u && (on & B_FRESH) != 0u && !leads(sampleAt(i))) { return; }
  lists[T.x0 * 3u + atomicAdd(&counts[C_PAINT], 1u)] = i;
}
@compute @workgroup_size(32)
fn paint(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_PAINT])) { return; }
  let i = lists[T.x0 * 3u + id.x];
  setTime(whoIs(i), sampleAt(i));
  loadHit(i);
  FOOT = (paths[slotAt(E_THR, i)].w + HIT.t) * S.pixelAngle + S.pixelWidth;
  let fresh = ((bitcast<u32>(paths[slotAt(E_RO, i)].w) >> 16u) & B_FRESH) != 0u;
  put(wornAt(i, fresh), dress(strike(HIT)));
}

/// La luz que recoge el camino donde da y por dónde sigue
@compute @workgroup_size(32)
fn turn(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_NOW])) { return; }
  let i = lists[atomicLoad(&counts[C_BASE]) + id.x];
  let w = whoIs(i);
  SEAT = i;
  loadRay(i);
  loadHit(i);
  let b = paths[slotAt(E_PREV, i)];
  let c = paths[slotAt(E_RAD, i)];
  let d = paths[slotAt(E_MISC, i)];
  let s = bitcast<u32>(d.z);
  P.prev = b.xyz;
  P.prevGain = b.w;
  let e0 = paths[slotAt(E_FIRST, i)];
  P.first = e0.xyz;
  P.lamps = e0.w;
  P.rad = c.xyz;
  P.cov = c.w;
  P.through = d.x;
  P.segment = bitcast<u32>(d.w) & 0xffffu;
  P.hops = bitcast<u32>(d.w) >> 16u;
  let guided = P.aovDone;
  if (!guided) {
    let e = paths[slotAt(E_ALB, i)];
    let f = paths[slotAt(E_NRM, i)];
    P.alb = e.xyz;
    P.dep = e.w;
    P.nrm = f.xyz;
    P.obj = bitcast<u32>(f.w);
  }
  setTime(w, s);
  if (PASSES || GROUPS) { openCell(w.i, s); }
  if (PASSES) { loadParts(i); }
  let opening = PASSES && opens();
  let fresh = P.fresh;
  P.fresh = false;
  let on = land(w.pixel, s, fresh);
  if (reel()) {
    if (NOW.mark != 0u) {
      let turns = paths[slotAt(E_NOW, i)].w;
      paths[slotAt(E_NOW, i)] = vec4f(bitcast<f32>(NOW.tri), packPlace(NOW.uv), bitcast<f32>(NOW.mark), turns + 1.0);
    } else { paths[slotAt(E_NOW, i)].w += 1.0; }
  }
  paths[slotAt(E_RAD, i)] = vec4f(P.rad, P.cov);
  if (PICKY && P.world != 0u) { saveCaught(i); }
  if (PICKY && P.seen.w > 0.0) { paths[slotAt(eSeen(), i)] = P.seen; }
  if (PASSES) { saveParts(i, opening); }
  if (!guided) {
    paths[slotAt(E_ALB, i)] = vec4f(P.alb, P.dep);
    paths[slotAt(E_NRM, i)] = vec4f(P.nrm, bitcast<f32>(P.obj));
  }
  if (on) {
    save(i, s);
    lists[(T.x0 - atomicLoad(&counts[C_BASE])) + atomicAdd(&counts[C_NEXT], 1u)] = i;
  } else {
    paths[slotAt(E_RO, i)].w = bitcast<f32>(marksOf());
    lists[T.x0 * 4u + atomicAdd(&counts[C_DONE], 1u)] = i;
  }
  if (pending != 0u) {
    for (var k = 0u; k < pending; k++) {
      let o = select(E_SHADE, eShade2() + (k - 1u) * 3u, k > 0u);
      paths[slotAt(o, i)] = vec4f(Q[k].ro, Q[k].far);
      paths[slotAt(o + 1u, i)] = vec4f(Q[k].rd, bitcast<f32>(Q[k].kind));
      // Con humo, el rayo de sombra sigue tirando de los mismos números al azar que llevaba el camino
      paths[slotAt(o + 2u, i)] = vec4f(Q[k].light, bitcast<f32>(hk));
    }
    lists[T.x0 * 2u + atomicAdd(&counts[C_SHADOW], 1u)] = i | ((pending - 1u) << 30u);
  }
}

/// Lo que le ha llegado a algo que recoge sombras, a lo que llevara
fn saveCaught(i: u32) {
  if (maxc(P.lit) > 0.0) { paths[slotAt(eLit(), i)] += vec4f(P.lit, 0.0); }
  if (maxc(P.open) > 0.0) { paths[slotAt(eLit() + 1u, i)] += vec4f(P.open, 0.0); }
  P.lit = vec3f(0.0);
  P.open = vec3f(0.0);
}
/// Los rayos de sombra que ha pedido la vuelta
@compute @workgroup_size(32)
fn shadow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_SHADOW])) { return; }
  let e = lists[T.x0 * 2u + id.x];
  let i = e & 0x3fffffffu;
  let w = whoIs(i);
  setTime(w, sampleAt(i));
  if (HAZE) {
    hazeSeed(w.pixel, sampleAt(i), 0u);
    hk = bitcast<u32>(paths[slotAt(E_SHADE + 2u, i)].w);
  }
  P.rad = vec3f(0.0);
  for (var k = 0u; k <= (e >> 30u); k++) {
    let o = select(E_SHADE, eShade2() + (k - 1u) * 3u, k > 0u);
    let a = paths[slotAt(o, i)];
    let b = paths[slotAt(o + 1u, i)];
    let q = Shade(a.xyz, a.w, b.xyz, bitcast<u32>(b.w), paths[slotAt(o + 2u, i)].xyz);
    if (PASSES || GROUPS) { openCell(w.i, 1u); }
    if (PASSES) { loadShade(i, q.kind); }
    shine(q, clearing(q));
    if (PICKY && worldOf(q.kind) != 0u) { saveCaught(i); }
    else if ((q.kind & SH_FLOOR) != 0u) {
      paths[slotAt(eLit(), i)] = vec4f(P.lit, 0.0);
      paths[slotAt(eLit() + 1u, i)] = vec4f(P.open, 0.0);
    }
  }
  if (maxc(P.rad) > 0.0) { paths[slotAt(E_RAD, i)] += vec4f(P.rad, 0.0); }
}

/// Los que han acabado suman lo suyo y dejan libre el puesto para la muestra siguiente del mismo píxel
@compute @workgroup_size(32)
fn retire(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&counts[C_DONE])) { return; }
  let i = lists[T.x0 * 4u + id.x];
  let w = whoIs(i);
  let s = sampleAt(i);
  var first = vec3f(0.0);
  if ((S.flags & F_BACK) != 0u) {
    // Para el fondo desenfocado hace falta saber por dónde salió
    newPath(w.x, w.y, w.pixel, s / S.split);
    first = P.rd;
  }
  let a = paths[slotAt(E_RAD, i)];
  let b = paths[slotAt(E_ALB, i)];
  let c = paths[slotAt(E_NRM, i)];
  P.rad = a.xyz;
  P.cov = a.w;
  P.alb = b.xyz;
  P.dep = b.w;
  P.nrm = c.xyz;
  P.obj = bitcast<u32>(c.w);
  P.ground = ((bitcast<u32>(paths[slotAt(E_RO, i)].w) >> 16u) & B_GROUND) != 0u;
  if (PICKY) {
    P.world = (bitcast<u32>(paths[slotAt(E_RO, i)].w) >> 5u) & 3u;
    P.seen = paths[slotAt(eSeen(), i)];
  }
  if ((S.flags & F_LIT) != 0u) {
    P.lit = paths[slotAt(eLit(), i)].xyz;
    P.open = paths[slotAt(eLit() + 1u, i)].xyz;
  }
  SUM = Sum();
  if (reel()) {
    let far = paths[slotAt(E_FAR, i)];
    SUM.obj = u32(max(paths[slotAt(E_SUM + 3u, i)].w, 0.0));
    SUM.far = far.x;
    SUM.votes = far.y;
    NOW = touchAt(paths[slotAt(E_NOW, i)]);
  }
  count(s, first);
  if (reel()) {
    let had = paths[slotAt(E_TOUCH, i)];
    let n = bitcast<f32>(bitcast<u32>(had.w) + SUM.same + 0x10000u);
    paths[slotAt(E_TOUCH, i)] = select(vec4f(had.xyz, n), vec4f(bitcast<f32>(TOUCH.tri), packPlace(TOUCH.uv), bitcast<f32>(TOUCH.mark), n), SUM.fresh);
    paths[slotAt(E_FAR, i)] = vec4f(SUM.far, SUM.votes, select(paths[slotAt(E_FAR, i)].z, 1.0, SUM.fresh), 0.0);
  }
  paths[slotAt(E_SUM, i)] += vec4f(SUM.colA, SUM.lum2);
  paths[slotAt(E_SUM + 1u, i)] += vec4f(SUM.colB, SUM.alpha);
  paths[slotAt(E_SUM + 2u, i)] += vec4f(SUM.alb, SUM.dep);
  let n = paths[slotAt(E_SUM + 3u, i)];
  paths[slotAt(E_SUM + 3u, i)] = vec4f(n.xyz + SUM.nrm, select(n.w, f32(SUM.obj), SUM.first || SUM.fresh));
  if ((S.flags & F_LIT) != 0u) {
    paths[slotAt(eLit() + 2u, i)] += vec4f(SUM.lit, 0.0);
    paths[slotAt(eLit() + 3u, i)] += vec4f(SUM.open, 0.0);
  }
  if ((S.flags & F_BACK) != 0u) { paths[slotAt(eBack(), i)] += vec4f(SUM.back, 0.0); }
  if (PICKY) { paths[slotAt(eSeen() + 1u, i)] += vec4f(SUM.seen, SUM.caught); }
  paths[slotAt(E_RO, i)].w = bitcast<f32>(B_IDLE << 16u);
  paths[slotAt(E_MISC, i)].z = bitcast<f32>(s + 1u);
}

/// Lo que ha sumado cada puesto, a la película
@compute @workgroup_size(32)
fn settle(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let w = whoIs(i);
  let some = T.x1 == 0u && T.y1 != 0u;
  if (i >= select(T.count, T.y1, some) || !w.on) { return; }
  SUM = Sum();
  // Un píxel repartido en varios puestos se junta aquí: a la película solo escribe uno
  for (var k = 0u; k < select(1u, copies(), some); k++) {
    let j = i + k * T.y1;
    let a = paths[slotAt(E_SUM, j)];
    let b = paths[slotAt(E_SUM + 1u, j)];
    let c = paths[slotAt(E_SUM + 2u, j)];
    let d = paths[slotAt(E_SUM + 3u, j)];
    SUM.colA += a.xyz;
    SUM.lum2 += a.w;
    SUM.colB += b.xyz;
    SUM.alpha += b.w;
    SUM.alb += c.xyz;
    SUM.dep += c.w;
    SUM.nrm += d.xyz;
    SUM.first = SUM.first || d.w >= 0.0;
    SUM.obj = max(SUM.obj, u32(max(d.w, 0.0)));
    if ((S.flags & F_LIT) != 0u) {
      SUM.lit += paths[slotAt(eLit() + 2u, j)].xyz;
      SUM.open += paths[slotAt(eLit() + 3u, j)].xyz;
    }
    if ((S.flags & F_BACK) != 0u) { SUM.back += paths[slotAt(eBack(), j)].xyz; }
    if (PICKY) {
      let v = paths[slotAt(eSeen() + 1u, j)];
      SUM.seen += v.xyz;
      SUM.caught += v.w;
    }
  }
  if (reel()) {
    let t = paths[slotAt(E_TOUCH, i)];
    let far = paths[slotAt(E_FAR, i)];
    TOUCH = touchAt(t);
    SUM.same = bitcast<u32>(t.w) & 0xffffu;
    SUM.shots = bitcast<u32>(t.w) >> 16u;
    SUM.steps = u32(paths[slotAt(E_NOW, i)].w);
    SUM.far = far.x;
    SUM.votes = far.y;
    SUM.fresh = far.z != 0.0;
  }
  putDown(w.i);
}

// ---- entre tarea y tarea: de lo que mide cada lista, cuántos grupos hacen falta
fn groups(k: u32, n: u32) {
  sizes[k * 4u] = (n + 31u) / 32u;
  sizes[k * 4u + 1u] = 1u;
  sizes[k * 4u + 2u] = 1u;
}
@compute @workgroup_size(1)
fn tallyBirth() {
  let n = atomicLoad(&counts[C_NOW]);
  atomicSub(&counts[C_LEFT], n - atomicLoad(&counts[C_HELD]));
  if (n != 0u) { atomicAdd(&counts[C_TURNS], 1u); }
  groups(0u, n);
}
@compute @workgroup_size(1)
fn tallyPaint() { groups(1u, atomicLoad(&counts[C_PAINT])); }
@compute @workgroup_size(1)
fn tallyTurn() {
  groups(2u, atomicLoad(&counts[C_SHADOW]));
  groups(3u, atomicLoad(&counts[C_DONE]));
}
@compute @workgroup_size(1)
fn tallyRetire() {
  let n = atomicLoad(&counts[C_NEXT]);
  atomicStore(&counts[C_BASE], T.x0 - atomicLoad(&counts[C_BASE]));
  atomicStore(&counts[C_NOW], n);
  atomicStore(&counts[C_HELD], n);
  for (var k = C_NEXT; k <= C_DONE; k++) { atomicStore(&counts[k], 0u); }
  groups(4u, select(0u, T.count, atomicLoad(&counts[C_LEFT]) != 0u && f32(n) < SHARE * f32(T.count)));
}
