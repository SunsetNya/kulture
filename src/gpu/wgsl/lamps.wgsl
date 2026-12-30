// Lo que se lee de una luz pasa por aquí: si se mueve, S.lit dice dónde están sus momentos (0 = está quieta)
/// Un número, tres seguidos y una dirección. `i`: dónde estaría en su registro de S.lights
fn LF(i: u32) -> f32 {
  if (MOTION && S.lit != 0u) {
    let at = data[S.lit + (i - S.lights) / LIGHT_STRIDE];
    if (at != 0u) {
      let x = spanOf(S.keys);
      let a = at + x.k * LIGHT_STRIDE + (i - S.lights) % LIGHT_STRIDE;
      return mix(F(a), F(a + LIGHT_STRIDE), x.s);
    }
  }
  return F(i);
}
fn LF3(i: u32) -> vec3f { return vec3f(LF(i), LF(i + 1u), LF(i + 2u)); }
fn LD3(i: u32) -> vec3f {
  if (MOTION && S.lit != 0u) { return normalize(LF3(i)); }
  return F3(i);
}
fn lightType(o: u32) -> u32 { return u32(F(o)); }
