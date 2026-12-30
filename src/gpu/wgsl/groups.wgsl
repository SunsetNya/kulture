// La imagen por luces: cuánto pone en cada punto cada luz, el entorno y cada cosa que brilla (los grupos de luces de Blender), todo con los mismos caminos. Va en el
// sitio de passes.wgsl, con las mismas funciones: cada luz se apunta en la película en cuanto se sabe cuánta es. Qué grupo es cada una lo dice una tabla en `data`
// (S.mats): las luces, el entorno y los objetos; y cuántos hay, S.aoFar en negativo.

const PASSES = false;
const GROUPS = true;
struct Parts { events: u32 }
var<private> SPLIT: Parts;
/// Dónde están en la película los grupos del píxel, y de quién es la luz que se va a apuntar
var<private> CELL: u32;
var<private> WHO: u32;
fn openCell(i: u32, sample: u32) { CELL = S.width * S.height * FILM_STRIDE + i * apartStride(); }
fn lampGroup(id: u32) -> u32 { return data[S.mats + id]; }
fn skyGroup() -> u32 { return data[S.mats + S.nLights]; }
fn thingGroup(obj: u32) -> u32 { return data[S.mats + S.nLights + 1u + obj]; }
/// El grupo, en los bits que sobran del `kind` de un rayo de sombra: del 24 al 26 y del 29 al 31
fn tagged(group: u32) -> u32 { return ((group & 7u) << 24u) | ((group >> 3u) << 29u); }
fn owes(who: u32) { WHO = who; }
fn lend(who: u32, c: vec3f) {
  if (P.ground || P.world != 0u || !finite(c.x + c.y + c.z) || all(c == vec3f(0.0))) { return; }
  let o = CELL + who * 3u;
  film[o] += c.x;
  film[o + 1u] += c.y;
  film[o + 2u] += c.z;
}
fn credit(c: vec3f) { lend(WHO, c); }
fn creditGlow(c: vec3f) -> bool { lend(WHO, c); return true; }
fn creditShade(kind: u32, c: vec3f) { lend(((kind >> 24u) & 7u) | ((kind >> 29u) << 3u), c); }
fn opens() -> bool { return false; }
fn shadePart(leaving: bool) -> u32 { return 0u; }
fn airPart() -> u32 { return 0u; }
fn turned(b: Bsdf, lw: vec3f, s: Scatter, leaving: bool) {}
fn scattered() {}
fn creditAround(open: f32) {}
fn noteTouch(at: Strike) {}
fn firstTouch(b: Bsdf, lw: vec3f, n: vec3f) {}
fn askAround(pixel: u32, sample: u32, p: vec3f, n: vec3f) {}
fn aimPart(b: Bsdf, lw: vec3f, wi: vec3f, light: vec3f, sent: vec3f) {}
