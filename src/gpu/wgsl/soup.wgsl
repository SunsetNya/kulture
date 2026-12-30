// La geometría como triángulos sueltos, en el orden de las hojas del árbol (la escribe src/gpu/encode.ts): lo que lee bvh.wgsl. Con las unidades de
// trazado de la tarjeta, en vez de este archivo va mesh.wgsl, que da las mismas funciones.

// Triángulo (orden de hoja): 3 vectores. v0 (w = objeto | ranura << 16 | no opaco << 24), e1 (w = índice original), e2
@group(0) @binding(3) var<storage, read> tris: array<vec4f>;
// Normales de las tres esquinas (orden de hoja), en octaedro de 2 × 16 bits
@group(0) @binding(4) var<storage, read> norms: array<u32>;

/// Un triángulo, sin colocar: su primera esquina y sus dos aristas; las normales de sus esquinas; su palabra (objeto | ranura << 16 | no opaco << 24)
/// y su número en la escena
fn triAt(i: u32) -> mat3x3f {
  if (MOTION && i >= S.bent) { return bentTri(i); }
  return mat3x3f(tris[i * 3u].xyz, tris[i * 3u + 1u].xyz, tris[i * 3u + 2u].xyz);
}
fn normalsAt(i: u32) -> mat3x3f {
  if (MOTION && i >= S.bent) { return bentNormals(i); }
  return mat3x3f(octDecode(norms[i * 3u]), octDecode(norms[i * 3u + 1u]), octDecode(norms[i * 3u + 2u]));
}
fn markAt(i: u32) -> u32 { return bitcast<u32>(tris[i * 3u].w); }
fn numberAt(i: u32) -> u32 { return bitcast<u32>(tris[i * 3u + 1u].w); }
/// En un vídeo, ¿son los triángulos de esta copia los mismos que en el fotograma de antes? Aquí, todos o ninguno (GpuTracer.epoch)
fn lasts(copy: u32) -> bool { return true; }

/// Un triángulo que se deforma, ahora: su primera esquina y sus dos aristas. Sus momentos van detrás de los triángulos
fn bentTri(i: u32) -> mat3x3f {
  let x = spanOf(S.frames);
  let a = (S.bentAt + x.k * S.nBent + i - S.bent) * 3u;
  let b = a + S.nBent * 3u;
  return mat3x3f(mix(tris[a].xyz, tris[b].xyz, x.s), mix(tris[a + 1u].xyz, tris[b + 1u].xyz, x.s), mix(tris[a + 2u].xyz, tris[b + 2u].xyz, x.s));
}
fn bentNormals(i: u32) -> mat3x3f {
  let x = spanOf(S.frames);
  let a = (S.bentAt + x.k * S.nBent + i - S.bent) * 3u;
  let b = a + S.nBent * 3u;
  return mat3x3f(
    normalize(mix(octDecode(norms[a]), octDecode(norms[b]), x.s)), normalize(mix(octDecode(norms[a + 1u]), octDecode(norms[b + 1u]), x.s)),
    normalize(mix(octDecode(norms[a + 2u]), octDecode(norms[b + 2u]), x.s)));
}

/// Dónde están las tres esquinas del triángulo `i`, que es del objeto O, en reposo. Van en el orden de la malla: si el objeto está reflejado, la
/// segunda y la tercera se cambian, como en el triángulo colocado
fn restAt(O: u32, i: u32) -> vec3u {
  let r = data[O + 34u] + (numberAt(i) - data[O + 33u]) * 18u;
  let k = select(3u, 6u, data[O + 39u] != 0u);
  return vec3u(r, r + k, r + 9u - k);
}
/// El punto y la normal en reposo, por lo que pesa cada esquina, en el espacio del dibujo; y la arista de la primera a otra
fn restPoint(O: u32, r: vec3u, w: vec3f) -> vec3f { return (w.x * F3(r.x) + w.y * F3(r.y) + w.z * F3(r.z)) * F(O + 35u) + F3(O + 36u); }
fn restNormal(O: u32, r: vec3u, w: vec3f) -> vec3f { return w.x * F3(r.x + 9u) + w.y * F3(r.y + 9u) + w.z * F3(r.z + 9u); }
fn restSide(O: u32, a: u32, b: u32) -> vec3f { return (F3(b) - F3(a)) * F(O + 35u); }

/// Con las unidades de trazado, los cantos pueden venir ya sumados (mesh.wgsl). Aquí no
fn patchAt(O: u32, i: u32, w: vec3f, a: vec3f, b: vec3f) {}
fn edgesHere(grid: u32, parts: u32) -> vec2f { return vec2f(0.0); }
