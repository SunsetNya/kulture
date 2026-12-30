// Lo que hay donde da un rayo: el punto, hacia dónde mira y su material ya vestido. Lo usan el trazador (path.wgsl) y el dibujante (draw.wgsl).

/// Un punto tocado: su cara, el sitio, las normales de la cara y de la superficie (`flipped`: la segunda venía del revés), lo que pesa cada
/// esquina, el objeto y el registro de su material
struct Strike { face: Face, p: vec3f, g: vec3f, n: vec3f, w: vec3f, obj: u32, slot: u32, flipped: bool }
fn strike(h: Hit) -> Strike {
  var o: Strike;
  o.face = faceAt(h);
  o.w = vec3f(1.0 - o.face.u - o.face.v, o.face.u, o.face.v);
  o.p = o.face.v0 + o.w.y * o.face.e1 + o.w.z * o.face.e2;
  let gl = cross(o.face.e1, o.face.e2);
  o.g = gl / max(length(gl), 1e-30);
  let n = o.w.x * o.face.n0 + o.w.y * o.face.n1 + o.w.z * o.face.n2;
  let nl = length(n);
  o.n = select(o.g, n / nl, nl > 1e-6);
  o.flipped = dot(o.n, o.g) < 0.0;
  if (o.flipped) { o.n = -o.n; }
  o.obj = o.face.word & 0xffffu;
  o.slot = slotOf(o.face.word);
  return o;
}
/// La superficie de un punto y su normal, ya con el relieve
struct Worn { s: Surf, n: vec3f }
/// ¿Es igual por todas partes?
fn plain(slot: u32) -> bool { return (data[slot + SLOT_COUNT] | data[slot + SLOT_PIECES]) == 0u; }
/// El material completo, con sus capas y su relieve. FOOT tiene que estar puesto
fn dress(at: Strike) -> Worn {
  let O = S.objs + at.obj * OBJ_STRIDE;
  let tri = numberAt(at.face.tri) - data[O + 33u];
  let rest = data[O + 34u];
  // Reflejado, la segunda esquina y la tercera están cambiadas
  BARY = select(at.w, at.w.xzy, data[O + 39u] != 0u);
  let e1 = at.face.e1;
  let e2 = at.face.e2;
  var n = at.n;
  var q: vec3f;
  var tn: vec3f;
  var r: vec3u;
  if (rest != 0u) {
    // Posado: el punto y la normal en reposo, interpolados con las baricéntricas del triángulo deformado
    r = restAt(O, at.face.tri);
    q = restPoint(O, r, at.w);
    tn = restNormal(O, r, at.w);
    if (at.flipped) { tn = -tn; }
    G0 = q;
    patchAt(O, at.face.tri, at.w, restSide(O, r.x, r.y), restSide(O, r.x, r.z));
  } else {
    let here = toForm(at.face.pose, at.p);
    q = mulRows4(O, here);
    G0 = q;
    patchAt(O, at.face.tri, at.w, mulRows4(O, toForm(at.face.pose, at.p + e1)) - q, mulRows4(O, toForm(at.face.pose, at.p + e2)) - q);
    tn = mulRows3(O + 12u, normalToForm(at.face.pose, n));
  }
  tn = normalize(tn);
  let s = surfaceAt(at.slot, q, tn, tri, 0u, max(FOOT * 0.25, 2e-5 * F(O + 30u)));
  if (data[at.slot + SLOT_RELIEF] != 0u) {
    // Relieve: la normal se inclina con la pendiente de la altura
    let grad = GRAD;
    var h: vec3f;
    if (rest != 0u) {
      // Posado: se conserva lo que sube la altura a lo largo de las dos aristas del triángulo
      let d1 = dot(grad, restSide(O, r.x, r.y));
      let d2 = dot(grad, restSide(O, r.x, r.z));
      let a11 = dot(e1, e1);
      let a12 = dot(e1, e2);
      let a22 = dot(e2, e2);
      let det = a11 * a22 - a12 * a12;
      if (det > 1e-30) { h = ((d1 * a22 - d2 * a12) * e1 + (d2 * a11 - d1 * a12) * e2) / det; }
    } else { h = fromForm(at.face.pose, mulRows3(O + 21u, grad)); }
    h -= dot(h, n) * n;
    let hl = length(h);
    if (hl > 1e-7) { n = normalize(n - h * select(1.0, 4.0 / hl, hl > 4.0)); }
  }
  return Worn(s, n);
}
