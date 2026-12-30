// Los cantos y los huecos de una malla, sumados una vez en una rejilla de puntos de cada triángulo (src/gpu/wear.ts; los lee edgesHere en
// mesh.wgsl). Aquí `data` lleva solo el campo de aristas.

struct Bake {
  // Desde qué punto y cuántos, dónde empieza la rejilla y en cuántas partes va cada lado
  start: u32, count: u32, to: u32, parts: u32,
  // La malla: su primer triángulo y su primer vértice en `verts` y en `rests` (+ 1; 0 = no los tiene aparte). Y dónde está el campo
  first: u32, vert: u32, rest: u32, edge: u32,
  width: f32, pad0: u32, pad1: u32, pad2: u32,
  // De la malla al campo: 3 filas de 4
  form: array<vec4f, 3>,
}
@group(0) @binding(22) var<uniform> B: Bake;
@group(0) @binding(23) var<storage, read_write> bakes: array<u32>;
fn bakePoint(v: u32) -> vec3f {
  if (B.rest == 0u) { return verts[v].xyz; }
  return rests[v - B.vert + B.rest - 1u].xyz;
}
@compute @workgroup_size(64)
fn bake(@builtin(workgroup_id) g: vec3u, @builtin(num_workgroups) wide: vec3u, @builtin(local_invocation_index) li: u32) {
  let n = (g.y * wide.x + g.x) * 64u + li;
  if (n >= B.count) { return; }
  let i = B.start + n;
  let each = gridSize(B.parts);
  let t = (B.first + i / each) * 3u;
  // Qué punto de la rejilla es: van por filas, cada una con uno menos
  var a = i % each;
  var b = 0u;
  while (a > B.parts - b) {
    a -= B.parts - b + 1u;
    b++;
  }
  let u = f32(a) / f32(B.parts);
  let v = f32(b) / f32(B.parts);
  let p = vec4f(bakePoint(corners[t]) * (1.0 - u - v) + bakePoint(corners[t + 1u]) * u + bakePoint(corners[t + 2u]) * v, 1.0);
  bakes[B.to + i] = pack2x16float(edgeSum(B.edge, vec3f(dot(B.form[0], p), dot(B.form[1], p), dot(B.form[2], p)), B.width));
}
