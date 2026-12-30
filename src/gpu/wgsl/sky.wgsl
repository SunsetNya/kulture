// El cielo pintado: el azul, las hebras altas y las nubes de coliflor, en una lámina de toda la vuelta (de `low` a 90 grados de altura). Se hace una vez y luego
// la leen los rayos que no dan en nada y los que rebotan en el agua. Quien lo lleva es src/draw/easel.ts.
// Una nube es un montón de bolas fundidas con bultos encima, en tres tamaños. Se pinta como la pintaría alguien: la luz se decide con la masa grande y los bultos solo la
// matizan; en los pliegues, el tono hondo; y entre tono y tono, un salto corto.

struct Sky {
  sun: vec3f, sunSize: f32,
  zenith: vec3f, curve: f32,
  middle: vec3f, low: f32,
  horizon: vec3f, wisps: f32,
  wispColor: vec3f, wispTurn: f32,
  glow: vec3f, halo: f32,
  size: vec2u, row: u32, count: u32,
  drift: f32, seed: f32, specks: f32, mist: f32,
}
// Una nube: hacia dónde está (fwd), su derecha y su arriba, lo que mide y sus tonos, de la luz a lo hondo
struct Cloud {
  right: vec3f, first: u32,
  up: vec3f, count: u32,
  fwd: vec3f, scale: f32,
  light: vec3f, detail: f32,
  tone0: vec3f, soft: f32,
  tone1: vec3f, seed: f32,
  tone2: vec3f, fade: f32,
  tone3: vec3f, reach: f32,
  blush: vec3f, fray: f32,
}
@group(0) @binding(0) var<uniform> K: Sky;
@group(0) @binding(1) var<storage, read> clouds: array<Cloud>;
@group(0) @binding(2) var<storage, read> blobs: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> sheet: array<u32>;

const PI = 3.14159265358979;

fn hash3(p: vec3i) -> vec3f {
  var q = vec3u(p) * vec3u(1664525u, 1013904223u, 2654435761u) + vec3u(374761393u, 668265263u, 1274126177u);
  q = (q ^ (q >> vec3u(15u))) * 2246822519u;
  q += q.yzx * q.zxy;
  q = (q ^ (q >> vec3u(13u))) * 3266489917u;
  q += q.zxy * q.yzx;
  return vec3f(q ^ (q >> vec3u(16u))) / 4294967295.0;
}
fn value(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = mix(mix(hash3(i).x, hash3(i + vec3i(1, 0, 0)).x, u.x), mix(hash3(i + vec3i(0, 1, 0)).x, hash3(i + vec3i(1, 1, 0)).x, u.x), u.y);
  let b = mix(mix(hash3(i + vec3i(0, 0, 1)).x, hash3(i + vec3i(1, 0, 1)).x, u.x), mix(hash3(i + vec3i(0, 1, 1)).x, hash3(i + vec3i(1, 1, 1)).x, u.x), u.y);
  return mix(a, b, u.z);
}
fn fbm(p: vec3f, n: i32) -> f32 {
  var a = 0.5;
  var s = 0.0;
  var q = p;
  for (var i = 0; i < n; i++) {
    s += a * value(q);
    q = q * 2.03 + vec3f(17.1, 3.7, 9.2);
    a *= 0.5;
  }
  return s;
}
/// Bultos redondos: lo que asoma, en este punto, la bola más alta de las que hay sembradas alrededor (0 a 1). Entre bola y bola queda un pliegue vivo
fn lumps(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  var best = 0.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let o = vec3i(x, y, z);
        let h = hash3(i + o);
        let d = vec3f(o) + h - f;
        let r = 0.72 + 0.28 * h.y;
        best = max(best, r * r - dot(d, d));
      }
    }
  }
  return sqrt(best);
}

/// La masa de la nube: bolas que se funden
fn mass(c: Cloud, p: vec3f) -> f32 {
  var d = 1e9;
  for (var i = 0u; i < c.count; i++) {
    let b = blobs[c.first + i];
    let e = length(p - b.xyz) - b.w;
    let k = 0.22 * b.w;
    let h = max(k - abs(d - e), 0.0) / k;
    d = min(d, e) - h * h * k * 0.25;
  }
  return d;
}
const BIG = 0.13;
const MID = 0.06;
const TINY = 0.022;
/// Con sus bultos: `fine` 1 los grandes, 2 los medianos, 3 todos. Por abajo son menos: la panza de una nube es lisa
fn body(c: Cloud, p: vec3f, fine: i32) -> f32 {
  var d = mass(c, p);
  let reach = (BIG + MID + TINY) * c.detail;
  if (d > reach * 1.05) { return d - reach * 0.75; }
  let q = p + 0.1 * (vec3f(value(p * 2.1 + c.seed), value(p * 2.1 + 40.0 + c.seed), value(p * 2.1 + 80.0)) - 0.5);
  let grow = c.detail * mix(0.45, 1.0, smoothstep(-0.1, 0.45, p.y));
  // Un jirón: el viento le ha comido trozos
  if (c.fray > 0.6) { d += 0.55 * (c.fray - 0.6) * max(0.0, fbm(q * 2.6 + c.seed * 3.0, 4) - 0.36); }
  d -= BIG * grow * lumps(q * 3.6 + c.seed);
  if (fine > 1) { d -= MID * grow * lumps(q * 8.0 + c.seed * 1.7); }
  if (fine > 2) { d -= TINY * grow * lumps(q * 18.0 + c.seed * 2.3); }
  return d;
}
fn facing(c: Cloud, p: vec3f, e: f32, fine: i32) -> vec3f {
  let k = vec2f(1.0, -1.0);
  return normalize(k.xyy * body(c, p + k.xyy * e, fine) + k.yyx * body(c, p + k.yyx * e, fine) + k.yxy * body(c, p + k.yxy * e, fine) + k.xxx * body(c, p + k.xxx * e, fine));
}

struct Seen { color: vec3f, cover: f32 }
fn cloudAt(c: Cloud, dir: vec3f, pixel: f32) -> Seen {
  let z = dot(dir, c.fwd);
  if (z <= 0.02) { return Seen(vec3f(0.0), 0.0); }
  let rd = normalize(vec3f(dot(dir, c.right), dot(dir, c.up), z));
  let away = 1.0 / c.scale;
  let ro = vec3f(0.0, 0.0, -away);
  // La bola que la contiene
  let mid = vec3f(0.0, c.reach * 0.5, 0.0);
  let b = dot(ro - mid, rd);
  let r = c.reach * 1.25;
  let s = b * b - (dot(ro - mid, ro - mid) - r * r);
  if (s <= 0.0) { return Seen(vec3f(0.0), 0.0); }
  var t = -b - sqrt(s);
  let end = -b + sqrt(s);
  var near0 = 1e9;
  var nearAt = t;
  var hit = false;
  for (var i = 0; i < 110; i++) {
    let p = ro + rd * t;
    let d = body(c, p, 3);
    let e = pixel * t;
    if (d < near0) {
      near0 = d;
      nearAt = t;
    }
    if (d < 0.4 * e) {
      hit = true;
      break;
    }
    t += max(d * 0.62, 0.5 * e);
    if (t > end) { break; }
  }
  var cover = 1.0;
  if (!hit) {
    // El borde: donde pasa rozando se deshilacha un poco
    let p = ro + rd * nearAt;
    let torn = c.fray * smoothstep(0.42, 0.75, fbm(p * 9.0 + c.seed, 4));
    cover = 1.0 - smoothstep(0.0, pixel * nearAt * 1.2 + 0.045 * torn, near0);
    if (cover <= 0.002) { return Seen(vec3f(0.0), 0.0); }
    t = nearAt;
  }
  let p = ro + rd * t;
  let big = facing(c, p, 0.07, 1);
  let mid0 = facing(c, p, 0.03, 2);
  let fine = facing(c, p, max(0.006, pixel * t), 3);
  // La sombra que se da a sí misma: se anda hacia la luz por la masa
  var open = 1.0;
  for (var i = 1; i <= 7; i++) {
    let h = 0.09 * f32(i);
    open = min(open, 0.5 + 2.6 * body(c, p + c.light * h + big * 0.03, 1) / h);
  }
  open = smoothstep(0.0, 1.0, open);
  // Lo hundido de un pliegue
  let fold = clamp((body(c, p + fine * 0.05, 3)) / 0.05, 0.0, 1.0);
  let fold2 = clamp((body(c, p + mid0 * 0.16, 2)) / 0.16, 0.0, 1.0);
  let l = 0.46 * dot(big, c.light) + 0.36 * dot(mid0, c.light) + 0.3 * dot(fine, c.light);
  // A la sombra también se ven los bultos: les llega la luz del cielo, de arriba
  let over = 0.5 + 0.5 * (0.45 * mid0.y + 0.4 * fine.y + 0.25 * dot(fine, c.light));
  var v = 0.08 + 0.42 * over * mix(0.3, 1.0, fold2) * mix(0.6, 1.0, fold);
  v += 0.62 * smoothstep(0.1, 0.95, l) * open * mix(0.6, 1.0, fold2) * mix(0.75, 1.0, fold);
  // De canto a la luz, el borde se enciende: es agua, y la deja pasar
  let edge = pow(1.0 - clamp(-dot(fine, rd), 0.0, 1.0), 2.5);
  v += edge * mix(0.06, 0.34, smoothstep(-0.2, 0.7, dot(mid0, c.light) + 0.35)) * open;
  // Con lo que manda la altura: arriba más clara
  v += 0.1 * smoothstep(0.0, c.reach, p.y) - 0.05;
  // La mano: cada tono, casi plano, y el salto entre uno y otro, corto
  let shaky = v + 0.05 * (fbm(p * 6.0 + 9.0, 3) - 0.45);
  let w = 0.05 + 0.13 * c.soft;
  var col = mix(c.tone3, c.tone2, smoothstep(0.27 - w, 0.27 + w, shaky));
  col = mix(col, c.tone1, smoothstep(0.47 - w, 0.47 + w, shaky));
  col = mix(col, c.tone0, smoothstep(0.69 - w * 0.8, 0.69 + w * 0.8, shaky));
  col = mix(col, col * 1.12, smoothstep(0.85, 1.05, shaky));
  // Un rubor en las sombras, a manchas
  let where0 = smoothstep(0.5, 0.72, fbm(p * 1.7 + c.seed + 30.0, 3)) * (1.0 - smoothstep(0.55, 0.8, shaky));
  col = mix(col, col * c.blush, where0);
  return Seen(col, cover);
}

/// Hebras altas: el viento las peina en una dirección y las rompe
fn wispsAt(dir: vec3f) -> f32 {
  if (dir.z < 0.02) { return 0.0; }
  let q = dir.xy / (dir.z + 0.12);
  let a = K.wispTurn;
  var p = vec2f(q.x * cos(a) + q.y * sin(a), -q.x * sin(a) + q.y * cos(a)) + K.drift * vec2f(0.6, 0.0);
  p += 0.55 * (vec2f(fbm(vec3f(p * 0.9, K.seed), 3), fbm(vec3f(p * 0.9 + 7.0, K.seed), 3)) - 0.45);
  let where0 = smoothstep(0.42, 0.62, fbm(vec3f(p * vec2f(0.7, 1.1), K.seed + 3.0), 4));
  // Mechones: muy largos a favor del viento y finísimos a través, cortados por un ruido a jirones. Como un pincel casi seco
  let comb = fbm(vec3f(p.x * 1.6, p.y * 17.0, K.seed + 11.0), 5);
  let tear = fbm(vec3f(p.x * 6.0, p.y * 11.0, K.seed + 23.0), 6);
  let dry = fbm(vec3f(p.x * 9.0, p.y * 90.0, K.seed + 37.0), 4);
  let hair = smoothstep(0.5, 0.6, comb * 0.5 + tear * 0.42 + dry * 0.16 + 0.12 * (where0 - 0.5));
  // Cerca del horizonte se amontonarían en rayas: ahí ya son nubes
  return where0 * hair * smoothstep(0.16, 0.5, dir.z);
}

fn pack9(c: vec3f) -> u32 {
  let v = clamp(c, vec3f(0.0), vec3f(65408.0));
  let m = max(max(v.x, v.y), v.z);
  let e = clamp(floor(log2(max(m, 1e-9))) + 1.0, -15.0, 16.0);
  let k = exp2(9.0 - e);
  let q = min(vec3u(round(v * k)), vec3u(511u));
  return q.x | (q.y << 9u) | (q.z << 18u) | (u32(e + 15.0) << 27u);
}

@compute @workgroup_size(8, 8)
fn wash(@builtin(global_invocation_id) id: vec3u) {
  let y = id.y + K.row;
  if (id.x >= K.size.x || y >= K.size.y) { return; }
  let az = (f32(id.x) + 0.5) / f32(K.size.x) * 2.0 * PI - PI;
  let el = mix(PI * 0.5, K.low, (f32(y) + 0.5) / f32(K.size.y));
  // Acimut 0: hacia +Y; crece hacia +X
  let dir = vec3f(sin(az) * cos(el), cos(az) * cos(el), sin(el));
  let pixel = 2.0 * PI / f32(K.size.x);
  let up = max(dir.z, 0.0);
  var col = mix(K.horizon, K.middle, 1.0 - exp(-up * 7.0));
  col = mix(col, K.zenith, smoothstep(0.05, 1.0, pow(up, K.curve)));
  // El sol: el corazón, blanco, y un halo que aclara el azul de alrededor
  let toSun = acos(clamp(dot(dir, K.sun), -1.0, 1.0));
  let core = select(0.0, 1.0 - smoothstep(K.sunSize * 0.75, K.sunSize * 1.15, toSun), K.sunSize > 0.0);
  // El halo aclara el azul hacia el del horizonte antes que hacia el blanco: sumado sin más, lo vuelve malva
  col = mix(col, K.horizon, clamp(K.halo * 0.95 * exp(-toSun * 3.6), 0.0, 0.85));
  var shine = K.glow * (K.halo * (0.12 * exp(-toSun * 5.5) + 1.1 * exp(-toSun * 24.0)));
  let w = wispsAt(dir) * K.wisps;
  col = mix(col, K.wispColor, clamp(w, 0.0, 1.0) * 0.92);
  var veil = 1.0;
  for (var i = 0u; i < K.count; i++) {
    let c = clouds[i];
    var s = cloudAt(c, dir, pixel);
    // Por debajo del horizonte no hay nube
    s.cover *= smoothstep(-0.035, -0.005, el);
    if (s.cover > 0.0) {
      // Las que están lejos y bajas se hunden en el color del horizonte
      let far = clamp(c.fade + K.mist * exp(-max(el, 0.0) * 14.0), 0.0, 0.9);
      col = mix(col, mix(s.color, K.horizon, far), s.cover);
      veil *= 1.0 - 0.85 * s.cover;
    }
  }
  col += shine * mix(0.35, 1.0, veil) + K.glow * core * 40.0 * veil;
  // La calima del horizonte
  col = mix(col, K.horizon, K.mist * exp(-max(el, 0.0) * 26.0));
  // Motas: chispas sueltas de luz, como las que se dejan los fondos pintados
  if (K.specks > 0.0) {
    let g = vec3f(dir * 90.0);
    let h = hash3(vec3i(floor(g)));
    let d = length(g - floor(g) - 0.25 - 0.5 * h);
    col += vec3f(0.9, 0.95, 1.0) * step(1.0 - 0.05 * K.specks, h.x) * smoothstep(0.1 * (0.4 + h.y), 0.0, d) * veil;
  }
  sheet[y * K.size.x + id.x] = pack9(col);
}
