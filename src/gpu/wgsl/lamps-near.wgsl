// Lo mismo que lamps.wgsl cuando las luces no son muchas: están juntas en un búfer uniforme, que la tarjeta lee mucho más deprisa. Con algo en
// movimiento hay un juego por instante de la tanda, cada uno con las luces ya puestas en el suyo (src/gpu/waves.ts). `i`: dónde estaría el número en
// su registro de S.lights

/// Vectores por juego: 64 luces de 7
const LAMP_SET = 448u;
@group(0) @binding(14) var<uniform> LAMPS: array<vec4f, 3584>;
fn LF(i: u32) -> f32 {
  let k = i - S.lights;
  return LAMPS[MOMENT * LAMP_SET + (k >> 2u)][k & 3u];
}
fn LF3(i: u32) -> vec3f { return vec3f(LF(i), LF(i + 1u), LF(i + 2u)); }
fn LD3(i: u32) -> vec3f { return LF3(i); }
fn lightType(o: u32) -> u32 { return u32(LF(o)); }
