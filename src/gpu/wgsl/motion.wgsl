// Lo que se mueve con el obturador abierto (las mismas cuentas que src/render/motion.ts). Cada camino lleva su instante y ve
// la escena tal como está en él. Solo se usa con MOTION; en una escena quieta, el compilador lo quita todo.

/// El instante del camino, de 0 (se abre) a 1 (se cierra)
var<private> TIME: f32 = 0.5;

/// Entre qué dos momentos de `n` cae el instante: el primero y cuánto se ha pasado de él
struct Span { k: u32, s: f32 }
fn spanAt(time: f32, n: u32) -> Span {
  let x = time * f32(n - 1u);
  let k = min(u32(x), n - 2u);
  return Span(k, x - f32(k));
}
fn spanOf(n: u32) -> Span { return spanAt(TIME, n); }

// Postura: 5 vectores por momento a partir de S.poses. 0 sitio (w = medio ángulo hasta la siguiente) · 1 giro ·
// 2 eje de ese ángulo (w = t22) · 3 t00, t01, t02, t11 · 4 t12
/// Dónde está ahora algo que se mueve entero: filas de la inversa, filas de la matriz y su sitio
struct Place { i0: vec3f, i1: vec3f, i2: vec3f, m0: vec3f, m1: vec3f, m2: vec3f, c: vec3f }
fn poseAt(pose: u32) -> Place {
  let x = spanOf(S.keys);
  let a = S.poses + ((pose - 1u) * S.keys + x.k) * 5u;
  let a0 = nodes[a];
  let a1 = nodes[a + 1u];
  let a2 = nodes[a + 2u];
  let h = x.s * a0.w;
  let b = a2.xyz * sin(h);
  let cs = cos(h);
  let v = a1.w * b + cs * a1.xyz + cross(a1.xyz, b);
  let w = a1.w * cs - dot(a1.xyz, b);
  // Los ejes de la forma, ya girados
  let ex = vec3f(1.0 - 2.0 * (v.y * v.y + v.z * v.z), 2.0 * (v.x * v.y + v.z * w), 2.0 * (v.x * v.z - v.y * w));
  let ey = vec3f(2.0 * (v.x * v.y - v.z * w), 1.0 - 2.0 * (v.x * v.x + v.z * v.z), 2.0 * (v.y * v.z + v.x * w));
  let ez = vec3f(2.0 * (v.x * v.z + v.y * w), 2.0 * (v.y * v.z - v.x * w), 1.0 - 2.0 * (v.x * v.x + v.y * v.y));
  // El estirón, triangular
  let t = mix(nodes[a + 3u], nodes[a + 8u], x.s);
  let t12 = mix(nodes[a + 4u].x, nodes[a + 9u].x, x.s);
  let t22 = mix(a2.w, nodes[a + 7u].w, x.s);
  let q = vec3f(1.0 / t.x, 1.0 / t.w, 1.0 / t22);
  let c0 = ex * t.x;
  let c1 = ex * t.y + ey * t.w;
  let c2 = ex * t.z + ey * t12 + ez * t22;
  return Place(
    q.x * ex - (t.y * q.x * q.y) * ey + ((t.y * t12 - t.z * t.w) * q.x * q.y * q.z) * ez, q.y * ey - (t12 * q.y * q.z) * ez, q.z * ez,
    vec3f(c0.x, c1.x, c2.x), vec3f(c0.y, c1.y, c2.y), vec3f(c0.z, c1.z, c2.z), mix(a0.xyz, nodes[a + 5u].xyz, x.s));
}

/// Las matrices de textura de lo que se mueve entero parten de su forma, no del mundo: así el dibujo va con él. Estas
/// llevan hasta allí un punto y una normal, y traen de vuelta un gradiente. `pose`: 0 = quieto
fn toForm(pose: u32, p: vec3f) -> vec3f {
  if (!MOTION || pose == 0u) { return p; }
  let w = poseAt(pose);
  let q = p - w.c;
  return vec3f(dot(w.i0, q), dot(w.i1, q), dot(w.i2, q));
}
fn normalToForm(pose: u32, n: vec3f) -> vec3f {
  if (!MOTION || pose == 0u) { return n; }
  let w = poseAt(pose);
  return w.m0 * n.x + w.m1 * n.y + w.m2 * n.z;
}
fn fromForm(pose: u32, g: vec3f) -> vec3f {
  if (!MOTION || pose == 0u) { return g; }
  let w = poseAt(pose);
  return w.i0 * g.x + w.i1 * g.y + w.i2 * g.z;
}

/// La cámara en un instante
struct Seat { eye: vec3f, tanX: f32, right: vec3f, tanY: f32, up: vec3f, fwd: vec3f }
fn seatNow(time: f32) -> Seat {
  if (!MOTION || S.seat == 0u) { return Seat(S.eye, S.tanX, S.right, S.tanY, S.up, S.fwd); }
  let x = spanAt(time, S.keys);
  let a = S.seat + x.k * 16u;
  let b = a + 16u;
  return Seat(
    mix(F3(a), F3(b), x.s), mix(F(a + 3u), F(b + 3u), x.s), normalize(mix(F3(a + 4u), F3(b + 4u), x.s)), mix(F(a + 7u), F(b + 7u), x.s),
    normalize(mix(F3(a + 8u), F3(b + 8u), x.s)), normalize(mix(F3(a + 12u), F3(b + 12u), x.s)));
}
/// Esa cámara, con lo que hace falta para saber por dónde sale cada rayo (lens.wgsl)
fn glassOf(c: Seat) -> Glass {
  let kind = select(select(select(L_NORMAL, L_FLAT, (S.flags & F_ORTHO) != 0u), L_FISH, (S.flags & F_FISH) != 0u), L_SPHERE, (S.flags & F_ROUND) != 0u);
  return Glass(c.eye, c.tanX, c.right, c.tanY, c.up, kind, c.fwd, S.shift, S.bend, S.gaze, S.piece);
}
