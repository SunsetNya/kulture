// Lo que se sabe de un triángulo tocado, sea quien sea el que lo haya encontrado: el árbol de cajas de aquí (bvh.wgsl) o las unidades de trazado
// de la tarjeta (rays.wgsl).

fn safeInv(d: vec3f) -> vec3f {
  // Una componente nula daría infinito · 0: se cambia por un número minúsculo del mismo signo
  let e = select(vec3f(1e-20), vec3f(-1e-20), d < vec3f(0.0));
  return 1.0 / select(d, e, abs(d) < vec3f(1e-20));
}

struct Hit { t: f32, u: f32, v: f32, tri: u32, copy: u32 }

/// De qué clase es un rayo (RAY en src/render/types.ts), y las marcas de un objeto: quién no lo ve (un bit por clase, desde T_HIDE) y qué papel hace
const RAY_CAMERA = 0u;
const RAY_DIFFUSE = 1u;
const RAY_REFLECTION = 2u;
const RAY_GLASS = 3u;
const RAY_SHADOW = 4u;
const RAY_AIR = 5u;
const T_HIDE = 5u;
const T_CATCHER = 2048u;
const T_HOLDOUT = 4096u;
fn traitsOf(obj: u32) -> u32 { return data[S.objs + obj * OBJ_STRIDE + 31u]; }
/// Qué ven los rayos que se tiran ahora: un bit por clase, el 6 para lo que recoge sombras y el 7 para todo. Lo miran las unidades de trazado (rays.wgsl)
var<private> EYE: u32 = 0xffu;
/// ¿No ve el rayo de ahora este triángulo?
fn unseen(tri: u32, copy: u32) -> bool {
  if (EYE == 0xffu) { return false; }
  let what = traitsOf(ownerOf(Hit(0.0, 0.0, 0.0, tri, copy)));
  if (EYE == 64u) { return (what & T_CATCHER) == 0u; }
  return ((what >> T_HIDE) & EYE) != 0u;
}

// Copia de una forma repetida: 6 vectores a partir de S.copies. Tres filas de la inversa (w = sitio en el mundo) y tres
// de la matriz (w = raíz de la forma, objeto, y 1 si está reflejada | postura << 1: si no es 0, se mueve y sus matrices salen
// de ahí). Los triángulos de la forma están sin colocar.
const COPY_SIZE = 6u;

/// La cara tocada, en el mundo: una esquina, las dos aristas, la normal de cada esquina, las baricéntricas, la palabra
/// de su triángulo (objeto | ranura << 16 | …), cuál es y, si se mueve entero, su postura (si no, 0)
struct Face { v0: vec3f, e1: vec3f, e2: vec3f, n0: vec3f, n1: vec3f, n2: vec3f, u: f32, v: f32, word: u32, tri: u32, pose: u32 }
fn faceAt(h: Hit) -> Face {
  let t = triAt(h.tri);
  let m = normalsAt(h.tri);
  var f = Face(t[0], t[1], t[2], m[0], m[1], m[2], h.u, h.v, markAt(h.tri), h.tri, 0u);
  if (h.copy != NONE) {
    let at = S.copies + h.copy * COPY_SIZE;
    let i0 = nodes[at];
    let i1 = nodes[at + 1u];
    let i2 = nodes[at + 2u];
    let m0 = nodes[at + 3u];
    let m1 = nodes[at + 4u];
    let m2 = nodes[at + 5u];
    var w = Place(i0.xyz, i1.xyz, i2.xyz, m0.xyz, m1.xyz, m2.xyz, vec3f(i0.w, i1.w, i2.w));
    if (MOTION) {
      f.pose = bitcast<u32>(m2.w) >> 1u;
      if (f.pose != 0u) { w = poseAt(f.pose); }
    }
    f.v0 = vec3f(dot(w.m0, f.v0) + w.c.x, dot(w.m1, f.v0) + w.c.y, dot(w.m2, f.v0) + w.c.z);
    f.e1 = vec3f(dot(w.m0, f.e1), dot(w.m1, f.e1), dot(w.m2, f.e1));
    f.e2 = vec3f(dot(w.m0, f.e2), dot(w.m1, f.e2), dot(w.m2, f.e2));
    // Las normales, con la traspuesta de la inversa
    f.n0 = normalize(w.i0 * f.n0.x + w.i1 * f.n0.y + w.i2 * f.n0.z);
    f.n1 = normalize(w.i0 * f.n1.x + w.i1 * f.n1.y + w.i2 * f.n1.z);
    f.n2 = normalize(w.i0 * f.n2.x + w.i1 * f.n2.y + w.i2 * f.n2.z);
    f.word = (f.word & 0xffff0000u) | bitcast<u32>(m1.w);
    if ((bitcast<u32>(m2.w) & 1u) != 0u) {
      // Reflejada: la segunda esquina y la tercera cambian de sitio, para que la cara mire hacia fuera
      let e = f.e1;
      f.e1 = f.e2;
      f.e2 = e;
      let n = f.n1;
      f.n1 = f.n2;
      f.n2 = n;
      f.u = h.v;
      f.v = h.u;
    }
  }
  return f;
}

/// La palabra de lo que se ha tocado (objeto | ranura << 16 | …), y su objeto
fn wordOf(h: Hit) -> u32 {
  let m = markAt(h.tri);
  if (h.copy == NONE) { return m; }
  return (m & 0xffff0000u) | bitcast<u32>(nodes[S.copies + h.copy * COPY_SIZE + 4u].w);
}
fn ownerOf(h: Hit) -> u32 { return wordOf(h) & 0xffffu; }

/// Parte de la luz que refleja un dieléctrico al entrar desde el aire con ese coseno
fn fresnel(c: f32, ior: f32) -> f32 {
  let ct = sqrt(1.0 - (1.0 - c * c) / (ior * ior));
  let rs = (c - ior * ct) / (c + ior * ct);
  let rp = (ior * c - ct) / (ior * c + ct);
  return (rs * rs + rp * rp) * 0.5;
}

/// Lo que lleva cruzado un rayo de sombra: la luz que le queda y lo que le quita lo recorrido por dentro de los vidrios (salidas − entradas)
struct Veil { through: vec3f, absorbed: vec3f }
/// Cruza el triángulo `i`, que no es opaco, en `p` (`hit`: a qué distancia y sus baricéntricas). true = ya no pasa nada
fn pane(v: ptr<function, Veil>, i: u32, copy: u32, d: vec3f, p: vec3f, hit: vec3f, solid: bool, within: u32) -> bool {
  var m = markAt(i);
  if (PICKY) {
    var who = m & 0xffffu;
    if (copy != NONE) { who = bitcast<u32>(nodes[S.copies + copy * COPY_SIZE + 4u].w); }
    // No da sombra
    if (((traitsOf(who) >> (T_HIDE + RAY_SHADOW)) & 1u) != 0u) { return false; }
  }
  // Hacia dónde mira la cara y las baricéntricas, ya en el mundo (ver faceAt)
  let t = triAt(i);
  var c = cross(t[1], t[2]);
  var uv = hit.yz;
  var pose = 0u;
  if (copy != NONE) {
    let at = S.copies + copy * COPY_SIZE;
    let mark = bitcast<u32>(nodes[at + 5u].w);
    if (MOTION) { pose = mark >> 1u; }
    if (pose != 0u) { c = fromForm(pose, c); }
    else { c = nodes[at].xyz * c.x + nodes[at + 1u].xyz * c.y + nodes[at + 2u].xyz * c.z; }
    m = (m & 0xffff0000u) | bitcast<u32>(nodes[at + 4u].w);
    if ((mark & 1u) != 0u) { uv = hit.zy; }
  }
  let slot = slotOf(m);
  let mean = slot + SLOT_MEAN;
  let hole = F(slot + SLOT_HOLE);
  var op = 1.0 - hole;
  if (CUTOUT && data[slot + SLOT_CUT] != 0u) {
    op = cutAt(slot, i, m & 0xffffu, toForm(pose, p), normalToForm(pose, c), uv);
    if (op >= 0.997) { return true; }
  }
  let across = dot(d, normalize(c));
  let open = (data[S.objs + (m & 0xffffu) * OBJ_STRIDE + 31u] & 1u) != 0u;
  var pass0 = 0.0;
  if (F(mean + 9u) > 0.0 && (open || !solid)) {
    let ior = F(mean + 10u);
    var c0 = abs(across);
    if (across > 0.0 && (m & 0xffffu) + 1u == within) { c0 = sqrt(max(0.0, 1.0 - ior * ior * (1.0 - c0 * c0))); }
    let f = fresnel(c0, ior);
    pass0 = select(1.0 - f, (1.0 - f) / (1.0 + f), open);
  }
  (*v).through *= 1.0 - op + F3(slot + SLOT_HOLE + 1u) * pass0 * op / max(1.0 - hole, 1e-4);
  if (maxc((*v).through) < 0.003) { return true; }
  if (!open && F(mean + 31u) > 0.0) {
    // Un líquido turbio quita también la luz que desvía: llega por los caminos que chocan dentro
    var murk = 0.0;
    if (F(mean + 17u) > 0.0 && F(mean + 9u) > 0.0 && (data[S.objs + (m & 0xffffu) * OBJ_STRIDE + 31u] & 2u) != 0u) { murk = F(mean + 17u) / max(1e-5, F(mean + 26u)); }
    (*v).absorbed += (F3(mean + 28u) + murk) * select(-hit.x, hit.x, across > 0.0);
  }
  return false;
}

/// Opacidad que da el recorte de una foto en un punto del triángulo `i` (una hoja da sombra de hoja). `c`: hacia dónde
/// mira la cara. Los dos, en el marco del que parten las matrices del objeto (ver toForm)
fn cutAt(slot: u32, i: u32, obj: u32, p: vec3f, c: vec3f, uv: vec2f) -> f32 {
  let O = S.objs + obj * OBJ_STRIDE;
  var n = mulRows3(O + 12u, c);
  G0 = mulRows4(O, p);
  if (data[O + 34u] != 0u) {
    let w = vec3f(1.0 - uv.x - uv.y, uv);
    let r = restAt(O, i);
    G0 = restPoint(O, r, w);
    n = restNormal(O, r, w);
  }
  let cover = samplePhoto(data[slot + SLOT_CUT], G0, normalize(n), numberAt(i) - data[O + 33u], WANT_COLOR);
  return clamp(mix(F(slot + 8u), PHO.alpha, F(slot + SLOT_CUT + 1u) * cover), 0.0, 1.0);
}

/// Registro de la ranura de material de un triángulo, a partir de su palabra (objeto | ranura << 16 | …)
fn slotOf(m: u32) -> u32 { return data[S.objs + (m & 0xffffu) * OBJ_STRIDE + 32u] + ((m >> 16u) & 0xffu) * SLOT_STRIDE; }
