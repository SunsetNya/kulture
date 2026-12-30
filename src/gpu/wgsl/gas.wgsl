// Humo, fuego y explosiones simulados: el aire va en una rejilla (la velocidad en las caras de cada celda, lo demás en su centro) y en cada paso se
// lleva a sí mismo, sube donde está caliente, se hincha donde arde, rodea lo sólido y se corrige para no comprimirse. De cada fotograma sale cuánto
// humo y cuánto calor hay en cada celda (`pack`). Lo que hay entre las marcas each y end se repite para cada búfer, con su nombre en el sitio del
// dólar (gas.ts). Lo que va por celda en S: humo, calor, combustible y nada.

struct Room {
  n: vec3u, shapes: u32,
  h: f32, dt: f32, time: f32, ground: f32,
  lift: f32, weight: f32, curl: f32, gust: f32,
  gustSize: f32, gustPace: f32, drag: f32, pulls: u32,
  burn: f32, warmth: f32, soot: f32, swell: f32,
  cool: f32, fade: f32, wind: vec2f,
  lo: vec3f, seed: f32,
  spark: f32, chill: f32, solid: u32, full: f32,
}
/// Un piso de la presión: el fino y el del doble de celda, y dónde empieza cada uno. `rim`: lo que pesa el borde abierto, que está siempre a media celda
/// de las finas; tratado como una celda más de las gordas quedaría lejísimos, y la cuenta se desboca
struct Floor { n: vec3u, off: u32, m: vec3u, next: u32, color: u32, rim: f32, a: u32, b: u32 }
@group(0) @binding(0) var<uniform> R: Room;
@group(0) @binding(1) var<uniform> G: Floor;
@group(0) @binding(2) var<storage, read> shapes: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> V0: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> V1: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> T: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> S0: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> S1: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> P: array<f32>;
@group(0) @binding(9) var<storage, read_write> D: array<f32>;
@group(0) @binding(10) var<storage, read_write> L: array<vec4f>;
/// Lo sólido, por celda: a qué velocidad va en cada una de sus tres caras de abajo y, en `w`, si están cerradas (bits 0 a 2), si su centro está dentro (3), de qué
/// malla que echa algo está al lado, contando desde uno (4 a 9), y cuánto (16 a 23). Sin nada sólido (R.solid 0) no se mira
@group(0) @binding(11) var<storage, read> B: array<vec4u>;
/// Cuánto hay abierto en cada cara de abajo, en todos los pisos de la presión: diez bits por cara
@group(0) @binding(12) var<storage, read_write> O: array<u32>;
/// Lo que se saca de cada fotograma: dos bytes por celda, humo (raíz) y calor
@group(0) @binding(13) var<storage, read_write> film: array<u32>;

fn ix(c: vec3u) -> u32 { return c.x + R.n.x * (c.y + R.n.y * c.z); }
fn clampi(c: vec3i) -> vec3u { return vec3u(clamp(c, vec3i(0), vec3i(R.n) - 1)); }
fn within_solid(i: u32) -> bool { return R.solid > 0u && (B[i].w & 8u) != 0u; }
fn shut(i: u32, k: u32) -> bool { return R.solid > 0u && ((B[i].w >> k) & 1u) != 0u; }

// ---- ruido
fn dice(p: vec3i, s: u32) -> vec3f {
  var q = vec3u(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  var n = (q.x ^ q.y ^ q.z ^ (s * 2654435769u)) * 1597334673u;
  n = (n ^ (n >> 15u)) * 2246822519u;
  let v = vec3u(n, n * 16807u, (n ^ (n >> 13u)) * 48271u);
  return vec3f(v >> vec3u(8u)) / 8388608.0 - 1.0;
}
fn hum(p: vec3f, s: u32) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var r = array<f32, 8>();
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    r[k] = dot(dice(i + o, s), f - vec3f(o));
  }
  return mix(mix(mix(r[0], r[1], u.x), mix(r[2], r[3], u.x), u.y), mix(mix(r[4], r[5], u.x), mix(r[6], r[7], u.x), u.y), u.z);
}
fn rough(p: vec3f, s: u32) -> f32 { return hum(p, s) + 0.5 * hum(p * 2.03 + 7.1, s + 1u) + 0.25 * hum(p * 4.1 + 3.7, s + 2u) + 0.125 * hum(p * 8.2 + 1.3, s + 3u); }

// ---- leer entre celdas (posiciones en celdas; la celda i va de i a i + 1)
//@each V0 T V1
fn face_$(p: vec3f, k: u32) -> f32 {
  var g = p - 0.5;
  g[k] = p[k];
  g = clamp(g, vec3f(0.0), vec3f(R.n) - 1.0);
  let c = min(vec3u(g), max(R.n, vec3u(2u)) - 2u);
  let w = g - vec3f(c);
  let i = ix(c);
  let y = R.n.x;
  let z = R.n.x * R.n.y;
  return mix(mix(mix($[i][k], $[i + 1u][k], w.x), mix($[i + y][k], $[i + y + 1u][k], w.x), w.y), mix(mix($[i + z][k], $[i + z + 1u][k], w.x), mix($[i + z + y][k], $[i + z + y + 1u][k], w.x), w.y), w.z);
}
fn wind_$(p: vec3f) -> vec3f { return vec3f(face_$(p, 0u), face_$(p, 1u), face_$(p, 2u)); }
//@end
//@each S0 T
fn cell_$(p: vec3f) -> vec4f {
  let g = clamp(p - 0.5, vec3f(0.0), vec3f(R.n) - 1.0);
  let c = min(vec3u(g), max(R.n, vec3u(2u)) - 2u);
  let w = g - vec3f(c);
  let i = ix(c);
  let y = R.n.x;
  let z = R.n.x * R.n.y;
  return mix(mix(mix($[i], $[i + 1u], w.x), mix($[i + y], $[i + y + 1u], w.x), w.y), mix(mix($[i + z], $[i + z + 1u], w.x), mix($[i + z + y], $[i + z + y + 1u], w.x), w.y), w.z);
}
//@end
fn outside(p: vec3f) -> bool { return any(p < vec3f(0.0)) || any(p > vec3f(R.n)) ; }

// ---- el aire se lleva a sí mismo (MacCormack: ida, vuelta y se corrige lo perdido, sin pasarse de lo que había alrededor)
fn facePoint(c: vec3u, k: u32) -> vec3f {
  var p = vec3f(c) + 0.5;
  p[k] = f32(c[k]);
  return p;
}
/// Lo que entra de fuera es aire quieto, o el viento: si entrara con la prisa que ya lleva el borde, cada vez entraría más deprisa y aplastaría lo de dentro
fn still(k: u32) -> f32 { return select(0.0, R.wind[k & 1u], k < 2u); }
fn behind(p: vec3f) -> vec3f {
  let s = R.dt / R.h;
  let mid = wind_V0(p - 0.5 * s * wind_V0(p));
  return mid * s;
}
@compute @workgroup_size(4, 4, 4)
fn carry1(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  var v = vec4f(0.0);
  for (var k = 0u; k < 3u; k++) {
    let p = facePoint(c, k);
    let q = p - behind(p);
    v[k] = select(face_V0(q, k), still(k), outside(q));
  }
  T[ix(c)] = v;
}
fn around(p: vec3f, k: u32) -> vec2f {
  var g = p - 0.5;
  g[k] = p[k];
  g = clamp(g, vec3f(0.0), vec3f(R.n) - 1.0);
  let b = min(vec3u(g), max(R.n, vec3u(2u)) - 2u);
  var lo = 1e30;
  var hi = -1e30;
  for (var q = 0u; q < 8u; q++) {
    let v = V0[ix(b + vec3u(q & 1u, (q >> 1u) & 1u, q >> 2u))][k];
    lo = min(lo, v);
    hi = max(hi, v);
  }
  return vec2f(lo, hi);
}
@compute @workgroup_size(4, 4, 4)
fn carry2(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  var v = vec4f(0.0);
  for (var k = 0u; k < 3u; k++) {
    let p = facePoint(c, k);
    let s = behind(p);
    if (outside(p - s)) { v[k] = T[i][k]; continue; }
    let e = around(p - s, k);
    v[k] = clamp(T[i][k] + 0.3 * (V0[i][k] - face_T(p + s, k)), e.x, e.y);
  }
  V1[i] = v;
}

// ---- lo que empuja
@compute @workgroup_size(4, 4, 4)
fn swirl(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let p = vec3f(c) + 0.5;
  let x = vec3f(1.0, 0.0, 0.0);
  let y = vec3f(0.0, 1.0, 0.0);
  let z = vec3f(0.0, 0.0, 1.0);
  let dx = wind_V1(p + x) - wind_V1(p - x);
  let dy = wind_V1(p + y) - wind_V1(p - y);
  let dz = wind_V1(p + z) - wind_V1(p - z);
  let w = vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * (0.5 / R.h);
  T[ix(c)] = vec4f(w, length(w));
}
/// Cuánto se está dentro de algo que echa humo, calor o aire (0 a 1), con el borde roto por ruido
fn within(o: u32, x: vec3f, i: u32) -> f32 {
  let a = shapes[o];
  let b = shapes[o + 1u];
  let e = shapes[o + 4u];
  let q = x - a.xyz;
  var d = 0.0;
  if (a.w > 4.5) {
    // Una malla: lo dice lo sólido, celda a celda
    if (R.solid == 0u) { return 0.0; }
    let w = B[i].w;
    if (((w >> 4u) & 63u) != u32(a.x)) { return 0.0; }
    let near = f32((w >> 16u) & 255u) / 255.0;
    if (b.w <= 0.0) { return near; }
    let grain = max(1e-4, e.w);
    // Por zonas: unas echan y otras no, y van cambiando
    return near * clamp(1.2 - 2.0 * b.w + 4.0 * b.w * rough(x / grain + vec3f(0.0, 0.0, -R.time * 0.7), u32(R.seed) + o), 0.0, 1.0);
  }
  switch (u32(a.w)) {
    case 0u: { d = length(q / vec3f(1.0, 1.0, b.z)) - b.x; }
    case 1u: { d = length(vec2f(length(q.xy) - b.x, q.z / b.z)) - b.y; }
    case 2u: { d = max(length(q.xy) - b.x, abs(q.z) - b.z); }
    case 3u: { d = abs(length(q) - b.x) - b.y; }
    default: { let m = abs(q) - vec3f(b.x, b.y, b.z); d = max(m.x, max(m.y, m.z)); }
  }
  let size = max(1e-4, e.w);
  if (b.w > 0.0) { d += b.w * rough(x / size + vec3f(0.0, 0.0, -R.time * 1.7), u32(R.seed) + o); }
  return clamp(0.5 - d / max(R.h * 1.5, 0.12 * size), 0.0, 1.0);
}
fn going(o: u32) -> bool { let e = shapes[o + 4u]; return R.time >= e.x && R.time < e.y; }
@compute @workgroup_size(4, 4, 4)
fn force(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  let s = S0[i];
  let p = vec3i(c);
  var f = vec3f(R.wind, 0.0) * R.drag;
  f.z += R.lift * s.y - R.weight * s.x;
  if (R.curl > 0.0) {
    let g = vec3f(
      T[ix(clampi(p + vec3i(1, 0, 0)))].w - T[ix(clampi(p - vec3i(1, 0, 0)))].w,
      T[ix(clampi(p + vec3i(0, 1, 0)))].w - T[ix(clampi(p - vec3i(0, 1, 0)))].w,
      T[ix(clampi(p + vec3i(0, 0, 1)))].w - T[ix(clampi(p - vec3i(0, 0, 1)))].w);
    let l = length(g);
    if (l > 1e-6) { f += R.curl * R.h * cross(g / l, T[i].xyz); }
  }
  let x = R.lo + (vec3f(c) + 0.5) * R.h;
  if (R.gust > 0.0) {
    let m = min(1.0, s.x + s.y + s.z);
    if (m > 1e-3) {
      let q = x / R.gustSize + vec3f(0.0, 0.0, R.time * R.gustPace);
      let u = u32(R.seed);
      f += R.gust * m * vec3f(rough(q, u + 11u), rough(q + 19.3, u + 23u), rough(q - 27.7, u + 37u));
    }
  }
  for (var k = 0u; k < R.pulls; k++) {
    let o = (R.shapes * 6u) + k * 4u;
    let a = shapes[o];
    let b = shapes[o + 1u];
    let e = shapes[o + 2u];
    if (R.time < b.z || R.time >= b.w) { continue; }
    let d = a.xyz - x;
    let r = max(length(d), R.h);
    let near = (r / b.x);
    let w = near * exp(1.0 - near);
    f += w * (a.w * d / r + b.y * cross(e.xyz, d / r));
  }
  L[i] = vec4f(f, 0.0);
}
@compute @workgroup_size(4, 4, 4)
fn push(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  var v = V1[i];
  let hold = exp(-R.drag * R.dt);
  for (var k = 0u; k < 3u; k++) {
    var b = vec3i(c);
    b[k] -= 1;
    v[k] = v[k] * hold + 0.5 * R.dt * (L[i][k] + L[ix(clampi(b))][k]);
    let x = R.lo + facePoint(c, k) * R.h;
    for (var j = 0u; j < R.shapes; j++) {
      let o = j * 6u;
      let g = shapes[o + 3u];
      let e = shapes[o + 4u];
      if (!going(o) || !(any(g != vec4f(0.0)) || e.z != 0.0)) { continue; }
      let w = within(o, x, i);
      if (w <= 0.0) { continue; }
      let q = x - shapes[o].xyz;
      let r = max(length(q), 1e-5);
      let flat = max(length(q.xy), 1e-5);
      let goal = g.xyz + g.w * q / r + e.z * vec3f(-q.y, q.x, 0.0) / flat;
      v[k] += w * (goal[k] - v[k]) * (1.0 - exp(-R.dt * 40.0));
    }
    if (k == 2u && R.ground > 0.0 && c.z == 0u) { v[k] = 0.0; }
    // Por una cara cerrada el aire va como lo sólido
    if (shut(i, k)) { v[k] = bitcast<f32>(B[i][k]); }
  }
  V1[i] = v;
}

// ---- que no se comprima: presión por pisos (cada uno, la mitad de fino)
fn burning(s: vec4f) -> f32 { return select(0.0, min(s.z, R.burn * R.dt), s.y > R.spark); }
@compute @workgroup_size(4, 4, 4)
fn gap(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  var d = 0.0;
  for (var k = 0u; k < 3u; k++) {
    var b = vec3i(c);
    b[k] += 1;
    if (b[k] < i32(R.n[k])) { d += V1[ix(vec3u(b))][k] - V1[i][k]; }
    else if (k == 2u && R.ground > 1.5) { d -= V1[i][k]; }
  }
  // Un sorbedor se lleva también el aire: sin ese desagüe, lo que no se comprime no puede acercarse
  let x = R.lo + (vec3f(c) + 0.5) * R.h;
  for (var k = 0u; k < R.pulls; k++) {
    let o = (R.shapes * 6u) + k * 4u;
    let b = shapes[o + 1u];
    let eat = shapes[o + 2u].w;
    let drain = shapes[o + 3u].x;
    if (eat <= 0.0 || drain == 0.0 || R.time < b.z || R.time >= b.w) { continue; }
    d += drain * R.h * (1.0 - smoothstep(0.6, 1.0, distance(x, shapes[o].xyz) / eat));
  }
  D[i] = select(d - R.swell * burning(S0[i]) / R.dt * R.h, 0.0, within_solid(i));
}
fn spot(c: vec3i) -> u32 { return G.off + u32(c.x) + G.n.x * (u32(c.y) + G.n.y * u32(c.z)); }
fn gate(i: u32, k: u32) -> f32 { return f32((O[i] >> (10u * k)) & 1023u) / 1023.0; }
/// Lo que suman las vecinas y cuántas cuentan: por los lados abiertos la presión es cero, y por el suelo y lo sólido no pasa nada
fn beside(c: vec3i) -> vec2f {
  var r = vec2f(0.0);
  for (var k = 0u; k < 3u; k++) {
    for (var s = -1; s <= 1; s += 2) {
      var b = c;
      b[k] += s;
      if (b[k] < 0 || b[k] >= i32(G.n[k])) {
        if (!(k == 2u && R.ground > select(1.5, 0.5, s < 0))) { r.y += G.rim; }
      } else {
        let j = spot(b);
        var a = 1.0;
        if (R.solid > 0u) { a = gate(select(j, spot(c), s < 0), k); }
        r += a * vec2f(P[j], 1.0);
      }
    }
  }
  return r;
}
/// Lo abierto de cada cara en el piso fino, y en los demás la media de las cuatro que junta
@compute @workgroup_size(4, 4, 4)
fn gates(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  var o = 0u;
  for (var k = 0u; k < 3u; k++) { if (!shut(i, k)) { o |= 1023u << (10u * k); } }
  O[i] = o;
}
@compute @workgroup_size(4, 4, 4)
fn wider(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= G.m)) { return; }
  var o = 0u;
  for (var k = 0u; k < 3u; k++) {
    var sum = 0u;
    for (var q = 0u; q < 4u; q++) {
      var f = c * 2u;
      f[(k + 1u) % 3u] += q & 1u;
      f[(k + 2u) % 3u] += q >> 1u;
      sum += (O[spot(vec3i(f))] >> (10u * k)) & 1023u;
    }
    o |= ((sum + 2u) >> 2u) << (10u * k);
  }
  O[G.next + c.x + G.m.x * (c.y + G.m.y * c.z)] = o;
}
@compute @workgroup_size(4, 4, 4)
fn relax(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= G.n) || ((c.x + c.y + c.z + G.color) & 1u) == 0u) { return; }
  let b = beside(vec3i(c));
  let i = spot(vec3i(c));
  P[i] = select(0.0, (b.x - D[i]) / b.y, b.y > 1e-3);
}
@compute @workgroup_size(4, 4, 4)
fn down(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= G.m)) { return; }
  var sum = 0.0;
  for (var q = 0u; q < 8u; q++) {
    let f = vec3i(c * 2u + vec3u(q & 1u, (q >> 1u) & 1u, q >> 2u));
    let b = beside(f);
    let i = spot(f);
    if (b.y > 1e-3) { sum += D[i] - (b.x - b.y * P[i]); }
  }
  let i = G.next + c.x + G.m.x * (c.y + G.m.y * c.z);
  D[i] = 0.5 * sum;
  P[i] = 0.0;
}
@compute @workgroup_size(4, 4, 4)
fn rise(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= G.n)) { return; }
  let g = (vec3f(c) + 0.5) * 0.5 - 0.5;
  let f = floor(g);
  let w = g - f;
  var sum = 0.0;
  for (var q = 0u; q < 8u; q++) {
    let o = vec3u(q & 1u, (q >> 1u) & 1u, q >> 2u);
    var b = vec3i(f) + vec3i(o);
    let t = mix(1.0 - w, w, vec3f(o));
    if (b.z < 0 && R.ground > 0.5) { b.z = 0; }
    if (b.z >= i32(G.m.z) && R.ground > 1.5) { b.z = i32(G.m.z) - 1; }
    if (any(b < vec3i(0)) || any(b >= vec3i(G.m))) { continue; }
    sum += t.x * t.y * t.z * P[G.next + u32(b.x) + G.m.x * (u32(b.y) + G.m.y * u32(b.z))];
  }
  P[spot(vec3i(c))] += sum;
}
@compute @workgroup_size(4, 4, 4)
fn free(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  var v = V1[i];
  for (var k = 0u; k < 3u; k++) {
    if (shut(i, k)) { continue; }
    if (c[k] > 0u) {
      var b = c;
      b[k] -= 1u;
      v[k] -= P[i] - P[ix(b)];
    } else if (k == 2u && R.ground > 0.0) { v[k] = 0.0; } else { v[k] -= P[i]; }
  }
  V1[i] = v;
}

// ---- humo, calor y combustible van con el aire
fn before(p: vec3f, way: f32) -> vec3f {
  let s = way * R.dt / R.h;
  var d = s * wind_V1(p - 0.5 * s * wind_V1(p));
  if (R.solid > 0u) {
    // De dentro de algo no viene nada: se queda a mitad de camino, o donde está
    for (var k = 0; k < 3; k++) {
      let q = p - d;
      if (outside(q) || (B[ix(clampi(vec3i(floor(q))))].w & 8u) == 0u) { break; }
      d *= select(0.5, 0.0, k == 1);
    }
  }
  return p - d;
}
@compute @workgroup_size(4, 4, 4)
fn drift1(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let q = before(vec3f(c) + 0.5, 1.0);
  T[ix(c)] = select(cell_S0(q), vec4f(0.0), outside(q));
}
@compute @workgroup_size(4, 4, 4)
fn drift2(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  let p = vec3f(c) + 0.5;
  let q = before(p, 1.0);
  var s = vec4f(0.0);
  if (!outside(q)) {
    let g = clamp(q - 0.5, vec3f(0.0), vec3f(R.n) - 1.0);
    let b = min(vec3u(g), max(R.n, vec3u(2u)) - 2u);
    var lo = vec4f(1e30);
    var hi = vec4f(-1e30);
    for (var k = 0u; k < 8u; k++) {
      let v = S0[ix(b + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u))];
      lo = min(lo, v);
      hi = max(hi, v);
    }
    s = clamp(T[i] + 0.5 * (S0[i] - cell_T(before(p, -1.0))), lo, hi);
  }
  // Arde: se gasta el combustible, calienta y deja hollín. Lo caliente se enfría deprisa y lo tibio, despacio
  let gone = burning(s);
  s.z -= gone;
  s.y += gone * R.warmth;
  s.x += gone * R.soot;
  if (s.y > 1e-4) { s.y = pow(pow(s.y, -3.0) + 3.0 * R.cool * R.dt, -1.0 / 3.0) * exp(-R.chill * R.dt); }
  s.x *= exp(-R.fade * R.dt);
  let x = R.lo + p * R.h;
  for (var j = 0u; j < R.shapes; j++) {
    let o = j * 6u;
    if (!going(o)) { continue; }
    let e = shapes[o + 2u];
    let w = within(o, x, i);
    if (w <= 0.0) { continue; }
    if (shapes[o + 5u].x > 0.0) { s = vec4f(max(s.xyz, w * e.xyz), 0.0); }
    else { s = vec4f(max(vec3f(0.0), s.xyz + w * R.dt * e.xyz), 0.0); }
  }
  // Lo que se traga un sorbedor
  for (var k = 0u; k < R.pulls; k++) {
    let o = (R.shapes * 6u) + k * 4u;
    let b = shapes[o + 1u];
    let eat = shapes[o + 2u].w;
    if (eat <= 0.0 || R.time < b.z || R.time >= b.w) { continue; }
    s = vec4f(s.xyz * mix(1.0, smoothstep(0.4, 1.0, distance(x, shapes[o].xyz) / eat), min(1.0, R.dt * 30.0)), s.w);
  }
  S1[i] = s;
}

/// Dentro de lo sólido, pegado a su piel, va lo que hay al otro lado: así el humo llega hasta ella. Si es tan fino que hay aire a los dos lados, lo menor de los
/// dos: no se cuela
@compute @workgroup_size(4, 4, 4)
fn skin(@builtin(global_invocation_id) c: vec3u) {
  if (any(c >= R.n)) { return; }
  let i = ix(c);
  if (!within_solid(i)) { return; }
  var sum = vec4f(0.0);
  var least = vec4f(1e30);
  var n = 0.0;
  var thin = false;
  for (var k = 0u; k < 3u; k++) {
    var sides = 0;
    for (var s = -1; s <= 1; s += 2) {
      var b = vec3i(c);
      b[k] += s;
      if (b[k] < 0 || b[k] >= i32(R.n[k])) { continue; }
      let j = ix(vec3u(b));
      if (within_solid(j)) { continue; }
      sides++;
      sum += S1[j];
      least = min(least, S1[j]);
      n += 1.0;
    }
    thin = thin || sides > 1;
  }
  S1[i] = select(select(sum / max(n, 1.0), least, thin), vec4f(0.0), n == 0.0);
}

// ---- lo que se guarda de un fotograma
fn coded(c: vec3u) -> u32 {
  let s = S0[ix(c)];
  // Junto a los lados abiertos se desvanece: que no se vea cortado
  let p = vec3f(c) + 0.5;
  let far = min(p, vec3f(R.n) - p);
  let edge = min(far.x, min(far.y, select(select(far.z, vec3f(R.n).z - p.z, R.ground > 0.5), 9.0, R.ground > 1.5)));
  let soft = smoothstep(0.0, 6.0, edge);
  return u32(sqrt(clamp(s.x * soft / R.full, 0.0, 1.0)) * 255.0 + 0.5) | (u32(clamp(s.y * soft * 100.0, 0.0, 255.0) + 0.5) << 8u);
}
@compute @workgroup_size(4, 4, 4)
fn pack(@builtin(global_invocation_id) c: vec3u) {
  let x = c.x * 2u;
  if (x >= R.n.x || c.y >= R.n.y || c.z >= R.n.z) { return; }
  film[ix(vec3u(x, c.y, c.z)) >> 1u] = coded(vec3u(x, c.y, c.z)) | (coded(vec3u(x + 1u, c.y, c.z)) << 16u);
}
