// Lo de passes.wgsl en la memoria de los caminos por oleadas: un vector más por puesto (APART en src/gpu/waves.ts), detrás de los rayos de sombra, con lo que hizo el
// camino en el primer sitio. Se escribe una vez, al pasar por él; por cuántos ha pasado va en las marcas del camino.

fn eParts() -> u32 { return eShade2() + 6u; }
/// `first`: hasta ahora no había pasado por ningún sitio
fn saveParts(i: u32, first: bool) {
  if (!first) { return; }
  let s = SPLIT.share;
  let a = SPLIT.aimed;
  paths[slotAt(eParts(), i)] = vec4f(bitcast<f32>(quarter(s.x, s.y)), bitcast<f32>(quarter(s.z, a.x)), bitcast<f32>(quarter(a.y, a.z)), f32(SPLIT.kind));
}
/// Dos números de 0 a 1 en uno, sin pasar por un real que no lo sea (de 0 a 2^30, los bits son los de un real corriente)
fn quarter(x: f32, y: f32) -> u32 { return (u32(clamp(x, 0.0, 1.0) * 32767.0 + 0.5) << 15u) | u32(clamp(y, 0.0, 1.0) * 32767.0 + 0.5); }
fn halves(v: f32) -> vec2f { let u = bitcast<u32>(v); return vec2f(f32(u >> 15u), f32(u & 0x7fffu)) / 32767.0; }
fn loadFirst(i: u32) {
  let v = paths[slotAt(eParts(), i)];
  let a = halves(v.x);
  let b = halves(v.y);
  SPLIT.share = vec3f(a, b.x);
  SPLIT.aimed = vec3f(b.y, halves(v.z));
  SPLIT.kind = u32(v.w);
}
/// Lo de un camino que ya ha pasado por algún sitio
fn loadParts(i: u32) { if (SPLIT.events != 0u) { loadFirst(i); } }
/// Y lo que hace falta para apuntar lo de un rayo de sombra
fn loadShade(i: u32, kind: u32) {
  if (!parted()) { return; }
  let what = (kind >> 24u) & 7u;
  if (what < 2u || what == 3u) { loadFirst(i); }
}
