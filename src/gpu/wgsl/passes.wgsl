// La imagen por partes: de dónde viene la luz de cada muestra (difuso, reflejo, transmisión, aire; directa o tras rebotar) y qué se toca primero. Solo va en los
// sombreadores de una imagen con pases; en los demás va passes-none.wgsl, con las mismas funciones vacías. Gemelo de src/render/parts.ts, que lo cuenta.
//
// Cada luz se apunta en la película en cuanto se sabe cuánta es: a cada píxel lo lleva un solo hilo a la vez, y así el camino no tiene que cargar con ellas hasta que
// acaba. Lo único que recuerda es qué hizo en el primer sitio.

/// Lo que se sabe de un camino. `events`: por cuántos sitios ha pasado su luz (0: aún se ve de frente). `kind`: qué hizo en el primero
struct Parts {
  // Qué parte del primer sitio es reflejo, por color: del camino que sigue y de la luz a la que se apunta ahí
  share: vec3f, events: u32,
  aimed: vec3f, kind: u32,
  // Lo primero que toca, hasta que se apunta
  tri: u32, mat: u32, u: f32, v: f32,
}
var<private> SPLIT: Parts;
/// Dónde están en la película las partes del píxel, y si esta muestra es la que abre un grupo de las que salen del mismo sitio
var<private> CELL: u32;
var<private> LEAD: bool;
const PASSES = true;
/// Y esto, para las de una imagen por luces (groups.wgsl)
const GROUPS = false;
fn owes(who: u32) {}
fn lampGroup(id: u32) -> u32 { return 0u; }
fn skyGroup() -> u32 { return 0u; }
fn thingGroup(obj: u32) -> u32 { return 0u; }
fn tagged(group: u32) -> u32 { return 0u; }
const K_SURFACE = 1u;
const K_THROUGH = 2u;
const K_AIR = 3u;
/// A qué va un rayo de sombra (en los bits 24 a 26 de su `kind`): a lo que ya va rebotando, al primer sitio, al aire que ve la cámara, a lo que sale de la piel, u
/// oclusión; de 5 en adelante, a nada (lo que alumbra al suelo invisible)
const SH_FIRST = 1u << 24u;
const SH_AIR = 2u << 24u;
const SH_SKIN = 3u << 24u;
const SH_AO = 4u << 24u;
const SH_NOBODY = 5u << 24u;

/// Lo que se guarda por píxel, detrás de la película (PASS en src/render/parts.ts)
const PASS_STRIDE = 78u;
fn openCell(i: u32, sample: u32) {
  CELL = S.width * S.height * FILM_STRIDE + i * PASS_STRIDE;
  LEAD = sample % S.split == 0u;
}
fn pass3(k: u32, c: vec3f) {
  if (all(c == vec3f(0.0))) { return; }
  let o = CELL + k;
  film[o] += c.x;
  film[o + 1u] += c.y;
  film[o + 2u] += c.z;
}
/// ¿Va a las partes? Lo que le llega al suelo invisible o a lo que recoge sombras no es de la imagen
fn counts_(c: vec3f) -> bool { return parted() && !P.ground && P.world == 0u && finite(c.x + c.y + c.z); }
/// Luz que encuentra el camino tras el primer sitio: `far`, 0 de primeras y 3 rebotando más
fn after(c: vec3f, far: u32) {
  if (SPLIT.kind == K_SURFACE) {
    pass3(far, c * (1.0 - SPLIT.share));
    pass3(6u + far, c * SPLIT.share);
  } else { pass3(select(18u, 12u, SPLIT.kind == K_THROUGH) + far, c); }
}

/// ¿Se quiere la luz repartida, o solo qué se toca?
fn parted() -> bool { return (S.flags & F_PARTED) != 0u; }
/// Aún no ha hecho nada en ningún sitio
fn opens() -> bool { return SPLIT.events == 0u; }
/// Luz que llega siguiendo el camino
fn credit(c: vec3f) {
  if (!counts_(c)) { return; }
  if (SPLIT.events == 0u) { pass3(18u, c); }
  else { after(c, select(3u, 0u, SPLIT.events == 1u)); }
}
/// Lo que se ve brillar de frente
fn creditGlow(c: vec3f) -> bool {
  if (SPLIT.events != 0u) { return false; }
  if (counts_(c)) { pass3(24u, c); }
  return true;
}
/// La de un rayo de sombra
fn creditShade(kind: u32, c: vec3f) {
  if (!parted() || !finite(c.x + c.y + c.z)) { return; }
  switch ((kind >> 24u) & 7u) {
    case 0u: { after(c, 3u); }
    case 1u: {
      pass3(39u, c);
      pass3(6u, c * SPLIT.aimed);
      pass3(0u, c * (1.0 - SPLIT.aimed));
    }
    case 2u: { pass3(18u, c); }
    case 3u: { after(c, 0u); }
    default: {}
  }
}
/// Cuánto del cielo se ve desde el primer sitio
fn creditAround(open: f32) { film[CELL + 42u] += open; }
/// Qué es un rayo de sombra que sale ahora. `leaving`: de donde la luz sale de un sólido
fn shadePart(leaving: bool) -> u32 {
  if (P.ground) { return SH_NOBODY; }
  if (SPLIT.events == 0u) { return SH_FIRST; }
  return select(0u, SH_SKIN, leaving && SPLIT.events == 1u);
}
fn airPart() -> u32 { return select(select(0u, SH_AIR, SPLIT.events == 0u), SH_NOBODY, P.ground); }

fn partOf(gloss: vec3f, all: vec3f) -> vec3f { return clamp(gloss / max(all, vec3f(1e-20)), vec3f(0.0), vec3f(1.0)); }

/// El primer sitio que toca: qué triángulo de su malla es, qué pesan ahí su segunda esquina y la tercera, y qué material lleva
fn noteTouch(at: Strike) {
  let O = S.objs + at.obj * OBJ_STRIDE;
  // Reflejado, la segunda esquina y la tercera están cambiadas
  let w = select(at.w, at.w.xzy, data[O + 39u] != 0u);
  SPLIT.tri = numberAt(at.face.tri) - data[O + 33u] + 1u;
  SPLIT.u = w.y;
  SPLIT.v = w.z;
  SPLIT.mat = data[data[S.mats + at.obj] + ((at.face.word >> 16u) & 0xffu)];
}
/// Unas muestras más de un número en las listas de recortes: seis por píxel, cada uno con cuántas lleva
fn passId(k0: u32, id: u32, times: f32) {
  let o = CELL + k0;
  for (var k = o; k < o + 12u; k += 2u) {
    let had = u32(film[k]);
    if (had == id || had == 0u) {
      film[k] = f32(id);
      film[k + 1u] += times;
      return;
    }
  }
}
/// Y de qué color es, por partes. Las que salen del mismo sitio (S.split) tocan lo mismo: lo apunta la primera por todas
fn firstTouch(b: Bsdf, lw: vec3f, n: vec3f) {
  if (!LEAD || SPLIT.tri == 0u) { return; }
  let k = f32(S.split);
  if (parted()) {
  let mu = abs(lw.z);
  var coat = 0.0;
  if (b.ext && b.kCoat > 0.0) {
    let ac = ggxAB(mu, b.coatRough);
    coat = b.kCoat * dielectric(mu, b.coatRough, COAT_IOR, ac.x + ac.y);
  }
  // De un vidrio, lo que refleja a ese ángulo y lo que deja pasar
  let c = clamp(mu, 1e-3, 1.0);
  let F = select(0.0, fresnel(c, b.ior), b.glass > 0.0);
  pass3(27u, (1.0 - b.glass) * max(b.diff + b.back + b.inner * b.tint + b.top - coat, vec3f(0.0)) * k);
  pass3(30u, ((1.0 - b.glass) * (b.espec + coat) + b.glass * F) * k);
  pass3(33u, b.glass * (1.0 - F) * b.tint * k);
  }
  film[CELL + 43u] += k;
  pass3(72u, n * k);
  if (film[CELL + 44u] == 0.0) {
    film[CELL + 44u] = f32(P.obj);
    film[CELL + 45u] = f32(SPLIT.tri - 1u);
    film[CELL + 46u] = SPLIT.u;
    film[CELL + 47u] = SPLIT.v;
  }
  passId(48u, P.obj, k);
  passId(60u, SPLIT.mat, k);
}
/// Hacia dónde sigue el camino: lo que hizo ahí
fn turned(b: Bsdf, lw: vec3f, s: Scatter, leaving: bool) {
  if (SPLIT.events == 0u) {
    let crosses = (s.flags & TRANSMIT) != 0u;
    SPLIT.kind = select(K_SURFACE, K_THROUGH, crosses && !(s.pdf > 0.0) && (s.flags & SUBSURFACE) == 0u);
    SPLIT.share = vec3f(select(0.0, 1.0, !crosses && !(s.pdf > 0.0)));
    if (!crosses && s.pdf > 0.0 && parted()) { SPLIT.share = partOf(glossOf(b, lw, s.wi), s.weight * (s.pdf / (1.0 - b.glass))); }
    SPLIT.events = 1u;
  } else if (!(leaving && SPLIT.events == 1u)) { SPLIT.events++; }
}
/// Un choque con lo que flota en el aire o en un líquido turbio
fn scattered() {
  if (SPLIT.events == 0u) { SPLIT.kind = K_AIR; }
  SPLIT.events++;
}
/// Pide saber cuánto del cielo le tapan a un punto las cosas de alrededor
fn askAround(pixel: u32, sample: u32, p: vec3f, n: vec3f) {
  if (!(S.aoFar > 0.0) || pending > 2u) { return; }
  let u = sample2D(pixel ^ 0x3ad8025fu, sample, DIM_PIXEL);
  let r = sqrt(u.x);
  let t = tangentOf(n);
  Q[pending] = Shade(p, S.aoFar, normalize(t * (r * cos(2.0 * PI * u.y)) + cross(n, t) * (r * sin(2.0 * PI * u.y)) + n * sqrt(max(0.0, 1.0 - u.x))), SH_AO, vec3f(1.0));
  pending++;
}
/// La luz a la que se apunta en el primer sitio: cuánta es, y qué parte se refleja (`sent`: lo que devuelve ahí el material, entre todo)
fn aimPart(b: Bsdf, lw: vec3f, wi: vec3f, light: vec3f, sent: vec3f) {
  if (SPLIT.events != 0u || !parted()) { return; }
  if (counts_(light)) { pass3(36u, light); }
  SPLIT.aimed = partOf(glossOf(b, lw, wi) * (1.0 - b.glass), sent);
}
