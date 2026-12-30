// Una dirección en 2 × 16 bits, sobre un octaedro desplegado: las normales van así. Igual que octEncode en src/gpu/encode.ts.

fn octDecode(e: u32) -> vec3f {
  let p = unpack2x16snorm(e);
  var n = vec3f(p, 1.0 - abs(p.x) - abs(p.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  return normalize(n);
}
fn octEncode(v: vec3f) -> u32 {
  let n = v / max(abs(v.x) + abs(v.y) + abs(v.z), 1e-30);
  let e = select((1.0 - abs(n.yx)) * select(vec2f(1.0), vec2f(-1.0), n.xy < vec2f(0.0)), n.xy, n.z >= 0.0);
  return pack2x16snorm(e);
}
