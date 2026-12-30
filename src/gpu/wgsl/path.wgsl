// El trazador de caminos en la GPU: qué le pasa a un camino en cada tramo. Quién lleva la cuenta de los caminos es otro archivo: turn.wgsl (cada
// invocación, un píxel de principio a fin) o wave.wgsl (todos a la vez, por tareas). Sigue paso a paso a src/render/integrator.ts (mismos
// números de muestreo, mismas decisiones), así que la imagen converge a la misma y se puede comprobar contra él.

struct Path {
  ro: vec3f, depth: u32,
  rd: vec3f, passes: u32,
  thr: vec3f, lastPdf: f32,
  rad: vec3f, travelled: f32,
  // Dónde fue el último rebote de verdad y cómo se apuntó desde ahí: la probabilidad de probar cada luz por lo que aporta (chanceOf), y en cuántos
  // sitios de lo que brilla, entre lo que brilla todo (0: en ninguno)
  prev: vec3f, prevGain: f32,
  lamps: f32,
  alb: vec3f, dep: f32,
  nrm: vec3f, obj: u32,
  // Lo que le llega al suelo invisible, con los objetos y sin ellos. Con `ground`, `rad` es lo que los objetos le devuelven
  lit: vec3f, open: vec3f, ground: bool,
  lastDelta: bool, specChain: bool, roughened: bool, covered: bool, aovDone: bool,
  // Absorción por metro del vidrio o líquido en el que va el rayo, y lo recorrido desde el último rebote de verdad a
  // través de vidrios y rejillas (para repartir la luz con la directa, que los cruza en línea recta)
  sigma: vec3f, through: f32,
  // En qué está metido: el sólido y el líquido (objeto + 1), con lo que desvían, y lo que tiñe el líquido
  wet: vec3f, solid: u32, liquid: u32, solidIor: f32, liquidIor: f32,
  // Cuántos trozos de ese líquido lleva encima, además del primero: donde se solapan son uno solo
  folds: u32,
  // Lo turbio que es: cuántas veces por metro se desvía la luz que va por dentro
  murk: f32,
  // Paseo por dentro de un sólido (dispersión interior): objeto + 1, extinción y albedo de cada choque, y pasos dados
  mt: vec3f, inside: u32,
  ms: vec3f, walk: u32,
  entered: u32, left: bool,
  // Lo que flota en el aire: tramos recorridos, choques y cuánto tapa el fondo este camino
  segment: u32, hops: u32, cov: f32,
  // El color del espectro con el que se queda al cruzar un vidrio que los separa (0 = todavía lleva todos)
  wave: f32,
  // Todavía no ha dado el primer paso
  fresh: bool,
  // Hacia dónde salió de la cámara, y si ha cruzado algún vidrio macizo
  first: vec3f, crossed: bool,
  // Lo último que tocó es de los que alumbran las luces solo para algunos
  chosen: bool,
  // De qué clase es el rayo (RAY_…). Y si ha tocado algo que recoge sombras, para cuál de las dos cuentas va: 1, la escena entera y la que solo tiene lo que
  // las recoge, que por ahora le dan lo mismo; 2, solo la entera; 3, solo la otra (ver `caught`)
  ray: u32, world: u32,
  // De la cámara hasta aquí solo ha cruzado vidrio pulido. Y lo que se ve del fondo por él, por color; el cuarto: 0, lo que no tape; 1, esto; 2, esto, y ahí hay
  // algo que recoge sombras
  sheer: bool, seen: vec4f,
}
var<private> P: Path;
/// Un vidrio más áspero que esto ya no deja ver lo de detrás (el de Blender)
const SHEER_ROUGH = 0.1;
/// Choques, como mucho, de un camino con lo que flota en el aire
const MAX_HOPS = 200u;
/// Lo que se ha torcido un rayo al cruzar un vidrio para que lo que se ve por él cuente como vidrio: el coseno de unos 2 grados
const BENT = 0.9995;

/// Entra en un sólido translúcido. De color y radio a extinción y albedo de choque: Chiang, Kutz y Burley, 2016, y lo que le falta a algo fino (`medium` en
/// src/render/integrator.ts, que lo cuenta)
fn sinkInto(obj: u32, color: vec3f, radius: vec3f) {
  P.inside = obj + 1u;
  P.entered = P.walk;
  let A = min(color, vec3f(0.999));
  let deep = 1.0 - exp(A * (-5.09406 + A * (2.61188 - A * 4.31805)));
  let thin = F(S.objs + obj * OBJ_STRIDE + 40u);
  let short = (1.0 - A) * (1.6 - 0.6 * A) * (1.0 - exp(-A / 0.06)) * thin;
  P.mt = max(1.0 / (max(radius, vec3f(1e-6)) * (1.9 - A + 3.5 * (A - 0.8) * (A - 0.8))), 2.0 * short / max(deep, vec3f(0.01)));
  P.ms = max(vec3f(0.0), deep - short * 20.0 * thin / (P.mt * (20.0 * thin + P.mt)));
}

/// Un rayo de sombra pendiente: de dónde sale, hacia dónde y hasta dónde, y la luz que trae si nada la tapa. Un paso deja
/// dos como mucho (el aire y la superficie; tres, si se pide la oclusión) y se miran todos juntos al acabar: con un solo sitio que cruce la escena, el
/// sombreador es la mitad de grande y compila en la mitad de tiempo.
struct Shade { ro: vec3f, far: f32, rd: vec3f, kind: u32, light: vec3f }
const SH_LIGHT = 0u;
/// Recortada, para que un golpe de suerte no deje un punto blanco
const SH_LIMIT = 1u;
/// Del suelo invisible: apunta cuánta le quitan los objetos
const SH_FLOOR = 2u;
/// De una luz que no da sombra
const SH_OPEN = 4u;
/// El vidrio macizo la tapa: con cáusticas, a esa luz se llega por el camino
const SH_SOLID = 8u;
// De 16 en 16, cuántas veces más vale (`often`); de 256 en 256, en qué está metido el punto; y arriba, a qué parte de la imagen va (passes.wgsl)
var<private> Q: array<Shade, 3>;
var<private> pending: u32;
fn ask(ro: vec3f, rd: vec3f, far: f32, light: vec3f, kind: u32) {
  if (!(maxc(light) > 0.0) || pending > 2u) { return; }
  Q[pending] = Shade(ro, far, rd, kind, light);
  pending++;
}
/// ¿Da sombra esa luz? (el entorno, siempre)
fn shades(id: u32) -> u32 { return tagged(select(lampGroup(id), skyGroup(), id == S.nLights)) | select(SH_OPEN, 0u, id == S.nLights || F(S.lights + min(id, max(S.nLights, 1u) - 1u) * LIGHT_STRIDE + 23u) % 2.0 > 0.5); }
/// ¿Es una luz solo para algunos objetos? (`only`; ellos llevan la marca 16)
fn picky(id: u32) -> bool { return (u32(F(S.lights + id * LIGHT_STRIDE + 23u)) & 2u) != 0u; }
/// Qué clases de rayo no ven esa luz, un bit por cada una (RAY_…)
fn dimmed(id: u32) -> u32 { return u32(F(S.lights + id * LIGHT_STRIDE + 23u)) >> 2u; }
/// Con cáusticas, una luz tan pequeña vista desde ahí (menos de cuatro grados, como el sol) sigue cruzando el vidrio en línea recta: ver SMALL en integrator.ts
const SMALL = 250.0;
fn solidly(pdf: f32) -> u32 { return select(0u, SH_SOLID, (S.flags & F_CAUSTICS) != 0u && pdf > 0.0 && pdf < SMALL); }
/// Para cuál de las dos cuentas va (P.world), en los bits 27 y 28
fn worldOf(kind: u32) -> u32 { return (kind >> 27u) & 3u; }
/// Dónde da un rayo de esa clase, sin contar lo que no ve. `only`: solo cuenta lo que recoge sombras
fn sight(ro: vec3f, rd: vec3f, far: f32, ray: u32, only: bool) -> Hit {
  if (!PICKY) { return intersect(ro, rd, far); }
  EYE = select(1u << ray, 64u, only);
  let h = intersect(ro, rd, far);
  EYE = 0xffu;
  return h;
}
/// Lo que deja pasar lo que haya por el camino de un rayo de sombra
fn clearing(q: Shade) -> vec3f {
  if ((q.kind & SH_OPEN) != 0u) { return vec3f(1.0); }
  if (PICKY && worldOf(q.kind) == 3u) { return select(vec3f(0.0), vec3f(1.0), sight(q.ro, q.rd, q.far, RAY_SHADOW, true).tri == NONE); }
  if (PICKY) { EYE = 1u << RAY_SHADOW; }
  var vis = visibility(q.ro, q.rd, q.far, (q.kind & SH_SOLID) != 0u, (q.kind >> 8u) & 0xffffu);
  if (PICKY) { EYE = 0xffu; }
  // Al suelo invisible la niebla le quita luz por igual: solo cuenta el humo
  if (HAZE && maxc(vis) > 0.0) { vis *= hazeClear(q.ro, q.rd, q.far, (q.kind & SH_FLOOR) == 0u); }
  return vis;
}
/// Apunta la luz de un rayo de sombra, sabiendo lo que deja pasar el camino
fn shine(q: Shade, vis: vec3f) {
  if ((q.kind & SH_FLOOR) != 0u) {
    P.lit = q.light * vis;
    P.open = q.light;
  } else if (PASSES && ((q.kind >> 24u) & 7u) == 4u) { creditAround(lum(vis)); }
  else {
    let c = limited(q.light * vis, (q.kind & SH_LIMIT) != 0u) * f32(1u + ((q.kind >> 4u) & 15u));
    let world = select(0u, worldOf(q.kind), PICKY);
    if (world != 0u) {
      // Si nada lo tapa con todo puesto, tampoco sin ello
      var bare = c;
      if (world == 1u && any(vis < vec3f(1.0))) { bare = select(vec3f(0.0), limited(q.light, (q.kind & SH_LIMIT) != 0u), sight(q.ro, q.rd, q.far, RAY_SHADOW, true).tri == NONE); }
      caught(world, c, bare);
      return;
    }
    P.rad += c;
    creditShade(q.kind, c);
  }
}
/// Choques, como mucho, de la luz que pasea por dentro de un sólido
const MAX_WALK = 256u;

/// Posición de cada dato de un píxel en la película (FILM_STRIDE números). El orden lo lee src/gpu/tracer.ts
const FILM_STRIDE = 25u;
/// Y en lo que se apunta detrás en un vídeo (TOUCH_STRIDE en src/gpu/tracer.ts): triángulo, sitio en él, copia, cuántas muestras han dado en ese objeto, cuántas
/// lleva, cuántos tramos han recorrido y los votos de `vote`. Y detrás, la lista de los píxeles a los que les tocan más
const TOUCH_STRIDE = 7u;

/// Con una comparación, y no mirando los bits: en Vulkan, el controlador da por hecho que de una cuenta no sale un infinito y se salta eso otro
fn finite(x: f32) -> bool { return abs(x) < 3e38; }

/// Gemela de insidePixel en sampler.ts
fn insidePixel(u: f32) -> f32 {
  let q = min(u, 1.0 - u);
  var s = pow(max(1.2158542 * q, 0.0), 1.0 / 3.0);
  if (s > 0.02) { for (var i = 0; i < 2; i++) { s -= (s - sin(PI * s) / PI - 2.0 * q) / (1.0 - cos(PI * s)); } }
  return select(1.5 - s, s - 0.5, u < 0.5);
}

/// Con qué número se sacan las muestras de un píxel: el que tiene en la imagen entera, aunque solo se trace un trozo. Así sale el mismo trozo, hasta el grano
fn pixelAt(x: u32, y: u32) -> u32 { return S.corner + y * S.wide + x + S.seed; }
/// `sample` elige por dónde del píxel sale: las muestras de un mismo grupo comparten rayo
/// Esa muestra cae fuera del círculo de un ojo de pez
var<private> DARK: bool = false;
fn newPath(x: u32, y: u32, pixel: u32, sample: u32) {
  let j = sample2D(pixel, sample, DIM_PIXEL);
  let size = vec2f(f32(S.width), f32(S.height));
  if (MOTION) { TIME = instantOf(pixel, sample); }
  let c = seatNow(seatTime(pixel, sample));
  let glass = glassOf(c);
  let line = lineOf(glass, vec2f(f32(x) + insidePixel(j.x), f32(y) + insidePixel(j.y)) / size, sideOf(glass, (vec2f(f32(x), f32(y)) + 0.5) / size));
  P.ro = line.o;
  P.rd = line.d;
  DARK = !line.lit;
  if ((S.flags & F_TEXELS) != 0u) {
    let o = S.texels + (y * S.width + x) * 12u;
    let n = vec3f(F(o + 3u), F(o + 4u), F(o + 5u));
    if (dot(n, n) > 0.0) {
      let p = vec3f(F(o), F(o + 1u), F(o + 2u)) + vec3f(F(o + 6u), F(o + 7u), F(o + 8u)) * (insidePixel(j.x) - 0.5) + vec3f(F(o + 9u), F(o + 10u), F(o + 11u)) * (insidePixel(j.y) - 0.5);
      P.ro = p + n * (2e-5 + 4e-6 * maxc(abs(p)));
      P.rd = -n;
    } else {
      // Ahí no hay superficie: que no dé con nada
      P.ro = vec3f(1e6, 1e6, 1e6);
      P.rd = normalize(vec3f(1.0, 1.0, 1.0));
    }
  }
  if (S.lensR > 0.0) {
    // Lente con tamaño: todos los rayos del píxel se cruzan en el plano de enfoque
    let l = sample2D(pixel ^ 0x2f6e2b1u, sample, DIM_PIXEL);
    let d = lensPoint(l) * S.lensR;
    let focus = P.ro + P.rd * (S.focusD / dot(P.rd, c.fwd));
    P.ro += c.right * d.x + c.up * d.y;
    P.rd = normalize(focus - P.ro);
  }
  if (DARK) {
    // Ahí no llega luz: que no dé con nada
    P.ro = vec3f(1e6, 1e6, 1e6);
    P.rd = normalize(vec3f(1.0, 1.0, 1.0));
  }
  P.fresh = true;
  P.thr = vec3f(1.0);
  P.rad = vec3f(0.0);
  P.depth = 0u;
  P.passes = 0u;
  P.lastPdf = 0.0;
  P.travelled = 0.0;
  P.wave = 0.0;
  P.prevGain = 0.0;
  P.lamps = 0.0;
  P.first = P.rd;
  P.crossed = false;
  P.chosen = false;
  P.ray = RAY_CAMERA;
  P.world = 0u;
  P.sheer = PICKY && (S.flags & F_SHEER) != 0u;
  P.seen = vec4f(0.0);
  P.alb = vec3f(0.0);
  P.nrm = vec3f(0.0);
  P.dep = 0.0;
  P.obj = 0u;
  P.lit = vec3f(0.0);
  P.open = vec3f(0.0);
  P.ground = false;
  P.lastDelta = true;
  P.specChain = true;
  P.roughened = false;
  P.covered = false;
  P.aovDone = false;
  P.sigma = vec3f(0.0);
  P.wet = vec3f(0.0);
  P.murk = 0.0;
  P.folds = 0u;
  P.solid = 0u;
  P.liquid = 0u;
  P.solidIor = 1.0;
  P.liquidIor = 1.0;
  P.through = 0.0;
  P.inside = 0u;
  P.walk = 0u;
  P.entered = 0u;
  P.left = false;
  P.segment = 0u;
  P.hops = 0u;
  P.cov = 0.0;
  SPLIT = Parts();
}
/// Punto del diafragma: disco, o polígono de `blades` palas
fn lensPoint(u: vec2f) -> vec2f {
  if (S.blades < 3.0) {
    let r = sqrt(u.x);
    let a = 2.0 * PI * u.y;
    return vec2f(r * cos(a), r * sin(a));
  }
  let k = floor(u.y * S.blades);
  let f = u.y * S.blades - k;
  let r = sqrt(u.x);
  let a0 = 2.0 * PI * k / S.blades;
  let a1 = 2.0 * PI * (k + 1.0) / S.blades;
  return r * mix(vec2f(cos(a0), sin(a0)), vec2f(cos(a1), sin(a1)), f);
}

/// `times`: por cuántas vale. El recorte va antes: si no, mirar menos veces quitaría luz
fn addLight(c0: vec3f, limit: bool, times: f32) {
  let c = limited(c0, limit) * times;
  if (PICKY && P.world != 0u) {
    caught(P.world, c, c);
    return;
  }
  P.rad += c;
  credit(c);
}
/// Luz de un camino que empezó en algo que recoge sombras: la que le llega con todo puesto (`lit`), y la que le llegaría si solo estuviera lo que las recoge
/// (`open`). Una entre otra dicen por cuánto se multiplica la foto de detrás. Los dos salen del mismo camino: donde nada cambia, dan lo mismo hasta el grano
fn caught(world: u32, c: vec3f, bare: vec3f) {
  if (world != 3u && finite(c.x + c.y + c.z)) { P.lit += c; }
  if (world != 2u && finite(bare.x + bare.y + bare.z)) { P.open += bare; }
}
fn limited(c: vec3f, limit: bool) -> vec3f {
  if (limit) {
    let l = lum(c);
    if (l > S.clampL) { return c * (S.clampL / l); }
  }
  return c;
}
/// Lo que brilla: si se ve de frente, en una imagen por partes va aparte
fn addGlow(c0: vec3f, limit: bool) {
  let c = limited(c0, limit);
  if (PICKY && P.world != 0u) {
    caught(P.world, c, c);
    return;
  }
  P.rad += c;
  if (!creditGlow(c)) { credit(c); }
}
fn power2(a: f32, b: f32) -> f32 {
  let r = b / a;
  return 1.0 / (1.0 + r * r);
}

struct Pick { id: u32, prob: f32 }
/// Elige una luz (o el entorno, id = nLights) con probabilidad proporcional a lo que aporta en p
fn pickLight(p: vec3f, u: f32) -> Pick {
  let n = S.nLights;
  var total = S.envWeight;
  for (var i = 0u; i < n; i++) { total += lightWeight(i, p); }
  P.prev = p;
  P.prevGain = 1.0 / max(total, 1e-30);
  if (!(total > 0.0)) { return Pick(NONE, 0.0); }
  let goal = u * total;
  var acc = 0.0;
  var last = Pick(NONE, 0.0);
  for (var i = 0u; i < n; i++) {
    let w = lightWeight(i, p);
    if (w > 0.0) {
      acc += w;
      last = Pick(i, w / total);
      if (goal < acc) { return last; }
    }
  }
  if (S.envWeight > 0.0) { return Pick(n, S.envWeight / total); }
  return last;
}

/// Un rayo de cámara llega al suelo invisible: cuánta luz le quitan los objetos. La niebla no cuenta, el humo sí
fn floorShadow(pixel: u32, sample: u32, p: vec3f) {
  let k = pickLight(p, sample1D(pixel, sample, DIM_LIGHT_PICK));
  if (k.id == NONE) { return; }
  let u = sample2D(pixel, sample, DIM_LIGHT);
  var l: LightSample;
  if (k.id == S.nLights) { l = sampleEnv(u); } else if (picky(k.id)) { return; } else { l = sampleLight(k.id, p, u); }
  if (!l.ok || !(l.dir.z > 1e-6)) { return; }
  let U = l.rad * (l.dir.z / (PI * select(k.prob, l.pdf * k.prob, l.pdf > 0.0)));
  if (!(lum(U) > 0.0) || !finite(lum(U))) { return; }
  ask(p + vec3f(0.0, 0.0, 2e-6 * (1.0 + maxc(abs(p)))), l.dir, l.dist * (1.0 - 1e-5), U, SH_FLOOR | shades(k.id));
}

/// Elige una luz para un punto del aire: hacia dónde está, hasta dónde llega su rayo de sombra, lo que da por color ya
/// dividido por la probabilidad de elegirla, y esa probabilidad (0 = una luz sin tamaño)
struct AirLight { dir: vec3f, pl: f32, rad: vec3f, far: f32, kind: u32 }
fn airLight(p: vec3f, pick: f32, u: vec2f) -> AirLight {
  let none = AirLight(vec3f(0.0, 0.0, 1.0), 0.0, vec3f(0.0), 0.0, 0u);
  let k = pickLight(p, pick);
  if (k.id == NONE) { return none; }
  var l: LightSample;
  if (k.id == S.nLights) { l = sampleEnv(u); } else if (picky(k.id)) { return none; } else {
    l = sampleLight(k.id, p, u);
    if (PICKY && (dimmed(k.id) & (1u << RAY_AIR)) != 0u) { return none; }
    // Dentro de una bombilla con tamaño no hay aire que alumbrar: da su luz hacia fuera
    let o = S.lights + k.id * LIGHT_STRIDE;
    if (!(l.pdf > 0.0) && lightType(o) != L_SUN && LF(o + 17u) > 0.0) { return none; }
  }
  if (!l.ok) { return none; }
  let far = l.dist * (1.0 - 1e-5);
  if ((S.flags & F_FLOOR) != 0u && l.dir.z < -1e-9 && p.z > S.floorZ && (S.floorZ - p.z) / l.dir.z < far) { return none; }
  let pl = select(k.prob, l.pdf * k.prob, l.pdf > 0.0);
  return AirLight(l.dir, select(0.0, pl, l.pdf > 0.0), l.rad / pl, far, shades(k.id));
}

/// Dónde da el rayo del camino
var<private> HIT: Hit;
const STRAYED = 0u;
const ROAMING = 1u;
const LANDED = 2u;
/// Una de cuántas veces se mira la luz directa en el choque número `hops` dentro de un líquido turbio (y vale por todas). En el primero, siempre: lo que se ve es
/// casi todo suyo. Gemela de `often` en integrator.ts
fn often(hops: u32) -> u32 { return min(12u, 1u + hops); }
/// Un choque a `t` de aquí, dentro de un líquido turbio: sale en cualquier dirección. false = se pierde
fn bump(pixel: u32, sample: u32, t: f32) -> bool {
  P.thr *= exp(-P.sigma * t);
  P.ro += P.rd * t;
  P.travelled += t;
  let z = 1.0 - 2.0 * sampleWalk(pixel, sample, P.walk + 1u, 0u);
  let ph = 2.0 * PI * sampleWalk(pixel, sample, P.walk + 1u, 1u);
  let q = sqrt(max(0.0, 1.0 - z * z));
  P.rd = vec3f(q * cos(ph), q * sin(ph), z);
  P.walk += 2u;
  P.aovDone = true;
  P.roughened = true;
  P.lastDelta = false;
  P.specChain = false;
  P.lastPdf = 0.0;
  P.through = 0.0;
  P.lamps = 0.0;
  if (P.depth < 2u) { P.depth++; }
  P.ray = RAY_AIR;
  scattered();
  P.hops++;
  if (P.hops > MAX_HOPS) { return false; }
  let m = maxc(P.thr);
  if (m < 0.5) {
    let s = max(m, 0.05);
    if (sample1D(pixel, sample, DIM_HASH + 1000u + P.walk) >= s) { return false; }
    P.thr /= s;
  }
  return true;
}
/// Busca dónde da el rayo y lo deja en HIT. La luz que pasea por dentro de un sólido da hasta `most` pasos seguidos: ahí no hay más que mirar que
/// dónde choca. STRAYED = se pierde por el camino; ROAMING = sigue dentro
fn seek(pixel: u32, sample: u32, most: u32) -> u32 {
  if (P.inside == 0u) {
    HIT = sight(P.ro, P.rd, FAR, P.ray, P.world == 3u);
    // En un líquido turbio, los choques en los que no se mira la luz directa se dan aquí, seguidos: el siguiente que sí, o el borde, es cosa de `land`
    if (P.murk > 0.0 && P.hops > 0u && P.liquid != 0u && P.solid == 0u && (S.flags & F_FLOOR) == 0u) {
      for (var k = 0u; k < most; k++) {
        if (HIT.tri == NONE) { break; }
        let t = -log(1.0 - sampleWalk(pixel, sample, P.walk, 0u)) / P.murk;
        if (t >= HIT.t || sampleWalk(pixel, sample, P.walk + 1u, 2u) * f32(often(P.hops)) < 1.0) { break; }
        if (!bump(pixel, sample, t)) { return STRAYED; }
        HIT = sight(P.ro, P.rd, FAR, P.ray, P.world == 3u);
      }
    }
    return LANDED;
  }
  var end = ROAMING;
  for (var stroll = 0u; stroll < most; stroll++) {
    // Cuánto avanza hasta el siguiente choque: se elige un canal de color y se compensa con los tres
    var pc = P.thr * P.ms;
    let sum = pc.x + pc.y + pc.z;
    if (!(sum > 0.0) || P.walk - P.entered > MAX_WALK) {
      end = STRAYED;
      break;
    }
    pc /= sum;
    let c = sampleWalk(pixel, sample, P.walk, 0u);
    let m = select(select(P.mt.z, P.mt.y, c < pc.x + pc.y), P.mt.x, c < pc.x);
    let reach = -log(1.0 - sampleWalk(pixel, sample, P.walk, 1u)) / m;
    // Por dentro de la piel solo cuenta ella: un ojo, un hueso o la ropa que se le mete no se tragan la luz
    var on = 0.0;
    for (var n = 0u; n < 13u; n++) {
      HIT = intersect(P.ro + P.rd * on, P.rd, reach - on);
      HIT.t += on;
      if (HIT.tri == NONE || ownerOf(HIT) + 1u == P.inside) { break; }
      on = HIT.t + 1e-6 * (1.0 + HIT.t);
    }
    let e = exp(-P.mt * HIT.t);
    if (HIT.tri != NONE) {
      P.thr *= e / dot(pc, e);
      P.walk++;
      end = LANDED;
      break;
    }
    // Choca por dentro y sale en cualquier dirección
    P.thr *= P.ms * P.mt * e / dot(pc, P.mt * e);
    P.ro += P.rd * HIT.t;
    let z = 1.0 - 2.0 * sampleWalk(pixel, sample, P.walk, 2u);
    let ph = 2.0 * PI * sampleWalk(pixel, sample, P.walk, 3u);
    let q = sqrt(max(0.0, 1.0 - z * z));
    P.rd = vec3f(q * cos(ph), q * sin(ph), z);
    P.walk++;
    // Los paseos que ya llevan poca luz se cortan al azar
    let k = maxc(P.thr);
    if (k < 0.5) {
      let s = max(k, 0.05);
      if (sample1D(pixel, sample, DIM_HASH + 1000u + P.walk) >= s) {
        end = STRAYED;
        break;
      }
      P.thr /= s;
    }
  }
  return end;
}

/// Lo que pasa donde da el rayo (HIT): su luz directa y por dónde sigue el camino. `fresh`: es el rayo del píxel. false = el camino acaba
fn land(pixel: u32, sample: u32, fresh: bool) -> bool {
  let ro = P.ro;
  var rd = P.rd;
  let leaving = P.inside != 0u;
  let found = HIT.tri != NONE;
  var tHit = HIT.t;
  var onFloor = false;
  var crash = Crash(-1.0, 0.0, vec3f(0.0));
  if (!leaving && (S.flags & F_FLOOR) != 0u && rd.z < -1e-9 && ro.z > S.floorZ) {
    let tf = (S.floorZ - ro.z) / rd.z;
    if (tf < tHit) {
      tHit = tf;
      onFloor = true;
    }
  }
  if (P.murk > 0.0 && P.liquid != 0u && P.solid == 0u && !leaving && found && !onFloor) {
    // Un líquido turbio: la luz choca con lo que lleva y sale en cualquier dirección. La directa se mira ahí mismo
    let t = -log(1.0 - sampleWalk(pixel, sample, P.walk, 0u)) / P.murk;
    if (t < tHit) {
      let times = select(often(P.hops), 1u, (S.flags & F_FLOOR) != 0u);
      let at = ro + rd * t;
      let l = airLight(at, sampleWalk(pixel, sample, P.walk, 1u), vec2f(sampleWalk(pixel, sample, P.walk, 2u), sampleWalk(pixel, sample, P.walk, 3u)));
      ask(at, l.dir, l.far, P.thr * exp(-P.sigma * t) * l.rad / (4.0 * PI), l.kind | (P.liquid << 8u) | ((times - 1u) << 4u) | SH_LIMIT | solidly(l.pl));
      return bump(pixel, sample, t);
    }
    P.walk++;
  }
  if (HAZE && !leaving) {
    hazeSeed(pixel, sample, P.segment);
    let prevAt = P.prev;
    let prevAll = P.prevGain;
    if (P.specChain) {
      // En lo que ve la cámara (y sus reflejos) la luz del aire se mira siempre, en un punto del tramo: los haces de
      // luz salen limpios aunque casi ningún rayo choque. Los choques traen la luz que rebota más veces
      let key = pixel ^ 0x1b873593u;
      let dim0 = P.segment * 3u;
      let u = sample2D(key, sample, dim0);
      let beam = beamPoint(ro, rd, tHit, u.x, u.y);
      if (beam.t >= 0.0) {
        let seen = hazeClear(ro, rd, beam.t, true) / beam.pdf;
        if (seen > 0.0) {
          let at = ro + rd * beam.t;
          let l = airLight(at, sample1D(key, sample, dim0 + 1u), sample2D(key, sample, dim0 + 2u));
          let air = hazeAt(ro, rd, beam.t, dot(rd, l.dir));
          let kind = select(SH_LIGHT, SH_LIMIT, P.depth >= 1u);
          addLight(P.thr * seen * air.glow, P.depth >= 1u, 1.0);
          ask(at, l.dir, l.far, P.thr * seen * air.scatter * l.rad, l.kind | kind | solidly(l.pl) | airPart());
        }
        if (!P.covered && (!found || onFloor)) {
          // Detrás no hay nada: el aire tapa el fondo solo en parte
          P.cov = hazeCover(ro, rd, tHit);
          P.alb = beam.tint * P.cov;
          P.nrm = -rd * P.cov;
          P.dep = (P.travelled + beam.t) * P.cov;
        }
      }
      let fire = hazeFire(ro, rd, tHit);
      if (maxc(fire) > 0.0) { addLight(P.thr * fire, P.depth >= 1u, 1.0); }
    }
    if (!P.covered && onFloor && (S.flags & F_FLOOR_ELSEWHERE) == 0u) { floorShadow(pixel, sample, ro + rd * tHit); }
    // Mirar la luz del aire ha cambiado las probabilidades de elegir cada luz: se vuelve a las del último rebote
    P.prev = prevAt;
    P.prevGain = prevAll;
    crash = hazeFlight(ro, rd, tHit);
    P.segment++;
    if (crash.t >= 0.0) { tHit = crash.t; }
    else if (!P.covered && onFloor) {
      if (PICKY) { P.seen = vec4f(vec3f(1.0 - P.cov), 2.0); }
      return false;
    }
  }
  // Tras un choque cuya luz directa ya se miró en su tramo, el camino no vuelve a contar las luces que encuentre
  let blind = !P.lastDelta && !(P.lastPdf > 0.0);
  // Luces con forma por el camino (no se ven desde la cámara, sí en reflejos y rebotes)
  if (!leaving && P.covered && S.nLights > 0u && !(PICKY && P.sheer)) {
    let lh = hitLights(ro, rd, tHit);
    if (lh.id != NONE) {
      var w = 1.0;
      if (blind || (P.through < 0.0 && lh.pdf >= SMALL) || (!P.chosen && picky(lh.id)) || (PICKY && ((dimmed(lh.id) >> P.ray) & 1u) != 0u)) { w = 0.0; }
      else if (!P.lastDelta) {
        let far = 1.0 + P.through / max(lh.t, 1e-9);
        w = power2(P.lastPdf, lh.pdf * chanceOf(lightWeight(lh.id, P.prev), P.prevGain) * far * far);
      }
      if (GROUPS) { owes(lampGroup(lh.id)); }
      addLight(P.thr * lh.rad * w, P.depth >= 2u && P.through >= 0.0, 1.0);
    }
  }
  if (HAZE && crash.t >= 0.0) {
    P.sheer = false;
    P.thr *= exp(-P.sigma * crash.t);
    let at = ro + rd * crash.t;
    P.travelled += crash.t;
    if (!P.covered) {
      P.covered = true;
      P.aovDone = true;
      if (found && !onFloor) {
        P.cov = 1.0;
        P.obj = ownerOf(HIT) + 1u;
        touched(HIT, false);
        P.alb = crash.color;
        P.nrm = -rd;
        P.dep = P.travelled;
      }
    }
    P.thr *= crash.color;
    let ahead = P.specChain;
    if (!ahead) {
      // En los rebotes, la luz directa se mira donde choca, y se reparte con la dirección que tome el camino
      let pick = hazeRandom();
      let u1 = hazeRandom();
      let l = airLight(at, pick, vec2f(u1, hazeRandom()));
      let ph = phase(crash.g, dot(rd, l.dir));
      ask(at, l.dir, l.far, P.thr * l.rad * (ph * select(1.0, power2(l.pl, ph), l.pl > 0.0)), l.kind | SH_LIMIT | solidly(l.pl));
    }
    // Sale desviada
    let z = phaseCos(crash.g, hazeRandom());
    let turn = 2.0 * PI * hazeRandom();
    let q = sqrt(max(0.0, 1.0 - z * z));
    let ax = tangentOf(rd);
    P.rd = normalize(ax * (q * cos(turn)) + cross(rd, ax) * (q * sin(turn)) + rd * z);
    P.ro = at;
    P.lastDelta = false;
    P.chosen = false;
    P.lastPdf = select(phase(crash.g, z), 0.0, ahead);
    P.lamps = 0.0;
    P.through = 0.0;
    P.specChain = false;
    P.roughened = true;
    if (P.depth < 2u) { P.depth++; }
    P.ray = RAY_AIR;
    scattered();
    P.hops++;
    if (P.hops > MAX_HOPS) { return false; }
    // Los caminos que ya llevan poca luz se cortan al azar
    let m = maxc(P.thr);
    if (m < 0.5) {
      let s = max(m, 0.05);
      if (hazeRandom() >= s) { return false; }
      P.thr /= s;
    }
    return true;
  }
  if (found) { P.thr *= exp(-P.sigma * tHit); }
  if (!found && !onFloor) {
    // El rayo se escapa: ve el entorno y los soles con tamaño
    if (PICKY && P.covered && P.sheer) { seeThrough(1.0); }
    else if (P.covered) {
      var w = select(1.0, 0.0, blind);
      if (!blind && !P.lastDelta && S.envWeight > 0.0) { w = power2(P.lastPdf, envPdf(rd) * chanceOf(S.envWeight, P.prevGain)); }
      if (P.through < 0.0 && S.envWeight > 0.0 && envPdf(rd) >= SMALL) { w = 0.0; }
      var c = vec3f(0.0);
      if (P.lastDelta) { c = envSeen(rd) * w; } else { c = envRadiance(rd) * w; }
      if (S.nLights > 0u) {
        let sun = sunsRadiance(rd, P.prev, select(P.prevGain, SURE, P.through < 0.0));
        if (sun.w > 0.0 && !(P.through < 0.0 && sun.w >= SMALL)) {
          let disc = sun.xyz * select(select(power2(P.lastPdf, sun.w), 0.0, blind), 1.0, P.lastDelta);
          if (GROUPS) {
            // El sol, por su lado: puede ser de otro grupo. Todos los que haya son del mismo
            owes(sunGroup());
            addLight(P.thr * disc, P.depth >= 2u && P.through >= 0.0, 1.0);
          } else { c += disc; }
        }
      }
      if (GROUPS) { owes(skyGroup()); }
      addLight(P.thr * c, P.depth >= 2u && P.through >= 0.0, 1.0);
    }
    return false;
  }

  // Lo que ve la cámara, a través del aire que haya por medio
  let aerial = data[S.env + 24u];
  var clear = vec3f(1.0);
  if (aerial != 0u && P.specChain && !leaving && (P.covered || !onFloor)) {
    let far = aerialAlong(aerial, ro, rd, tHit, false);
    if (GROUPS) { owes(skyGroup()); }
    addLight(P.thr * far.light, false, 1.0);
    P.thr *= far.through;
    clear = far.through;
  }

  // ---- punto de impacto: posición, normales y material
  var p: vec3f;
  var g: vec3f;
  var n: vec3f;
  var s: Surf;
  var ho = vec3f(0.0); // desplazamiento que evita sombras falsas en mallas de pocos polígonos
  var thin = false;
  var obj = NONE;
  var pose = 0u;
  var lengthwise = vec3f(0.0);
  var own0 = NONE; // la ranura de su material
  FOOT = (P.travelled + tHit) * S.pixelAngle + S.pixelWidth;
  if (onFloor) {
    p = ro + rd * tHit;
    p.z = S.floorZ;
    if (PICKY && (S.flags & F_FLOOR_ELSEWHERE) != 0u && (!P.covered || P.sheer)) {
      // La sombra va en otra capa. Lo que tuviera debajo no se ve
      if (P.covered) { seeThrough(1.0); }
      return false;
    }
    if (PICKY && P.covered && P.sheer) {
      // Por un vidrio: su sombra, y el fondo
      floorShadow(pixel, sample, p);
      seeThrough(2.0);
      return false;
    }
    if (!P.covered) {
      floorShadow(pixel, sample, p);
      // Y lo que los objetos le devuelven: el color de una pared cercana, la luz de una pantalla. Las luces y el cielo ya están contados
      let u = sample2D(pixel, sample, DIM_BSDF);
      let r = sqrt(u.x);
      P.rd = vec3f(r * cos(2.0 * PI * u.y), r * sin(2.0 * PI * u.y), sqrt(max(0.0, 1.0 - u.x)));
      P.ro = p + vec3f(0.0, 0.0, 2e-6 * (1.0 + maxc(abs(p))));
      P.covered = true;
      P.aovDone = true;
      P.ground = true;
      P.roughened = true;
      P.specChain = false;
      P.lastDelta = false;
      P.travelled += tHit;
      P.depth = 1u;
      P.ray = RAY_DIFFUSE;
      return true;
    }
    g = vec3f(0.0, 0.0, 1.0);
    n = g;
    s.color = S.floorColor;
    s.rough = 0.9;
    s.opacity = 1.0;
    s.ior = 1.5;
    if ((S.flags & F_SKY_FLOOR) != 0u) {
      // El suelo es el del entorno: mate del todo, y del color que hay ahí
      s.color = min(envRadiance(rd) * S.floorColor, vec3f(select(0.95, 4.0, P.specChain)));
      s.ior = 1.0001;
      s.ext = true;
    }
  } else {
    let at = strike(HIT);
    let face = at.face;
    let v0 = face.v0;
    let e1 = face.e1;
    let e2 = face.e2;
    // Si es pelo: por dónde va la hebra, que es el lado largo del triángulo
    let e3 = e2 - e1;
    lengthwise = select(select(e2, e3, dot(e3, e3) > dot(e2, e2)), select(e1, e3, dot(e3, e3) > dot(e1, e1)), dot(e1, e1) > dot(e2, e2));
    let w = at.w;
    p = at.p;
    g = at.g;
    obj = at.obj;
    pose = face.pose;
    let O = S.objs + obj * OBJ_STRIDE;
    own0 = at.slot;
    // Material: completo en lo que ve la cámara (y tras espejos); la media de la ranura en los rebotes
    let worn = wearing(at, fresh);
    s = worn.s;
    n = worn.n;
    thin = (data[O + 31u] & 1u) != 0u;
    if ((S.flags & F_TEXELS) != 0u && !P.covered && !leaving) {
      // La luz que llega, sea del color que sea lo que la recibe
      let bump = s.height;
      s = Surf();
      s.color = vec3f(1.0);
      s.rough = 1.0;
      s.opacity = 1.0;
      s.ior = 1.0001;
      s.height = bump;
      s.ext = true;
      s.filmIor = 1.5;
      thin = false;
    }
    // Opacidad: parte de los rayos pasan de largo, como a través de una rejilla fina
    if (s.opacity < 1.0 && !leaving && P.passes < 16u && sampleOpacity(pixel, sample, P.passes) >= s.opacity) {
      P.passes++;
      P.ro = p + g * (select(-1.0, 1.0, dot(rd, g) > 0.0) * 2e-6 * (1.0 + maxc(abs(p))));
      P.travelled += tHit;
      P.through += tHit;
      return true;
    }
    if (PICKY && !leaving) {
      let what = traitsOf(obj);
      if (P.covered && P.sheer && (what & T_HOLDOUT) != 0u) {
        seeThrough(1.0);
        return false;
      }
      if (!P.covered && (what & T_HOLDOUT) != 0u) {
        // Un hueco: ni esto ni lo de detrás
        P.rad = vec3f(0.0);
        P.cov = 0.0;
        return false;
      }
      if (P.covered && P.sheer && (what & T_CATCHER) != 0u) {
        // Por un vidrio se ve la foto, con las sombras que recoge
        seeThrough(2.0);
        P.sheer = false;
        P.world = 1u;
        P.aovDone = true;
      } else if (!P.covered && (what & T_CATCHER) != 0u) {
        P.covered = true;
        P.aovDone = true;
        P.world = 1u;
        P.dep = P.travelled + tHit;
        // El aire hasta ahí ya está en la foto de detrás
        if (aerial != 0u) { P.rad = vec3f(0.0); }
      } else if (P.world == 1u && (what & T_CATCHER) == 0u) {
        // Da con algo que solo está en una de las dos: se sigue por una, a suertes, y cuenta doble
        P.thr *= 2.0;
        if (sample1D(pixel ^ 0x6c078965u, sample, DIM_HASH + 40u + P.depth) < 0.5) { P.world = 2u; }
        else {
          P.world = 3u;
          P.ro = p + rd * (2e-6 * (1.0 + maxc(abs(p))));
          P.travelled += tHit;
          P.through += tHit;
          return true;
        }
      }
    }
    if (PASSES && !P.covered) { noteTouch(at); }
    // Empuja el origen de los rayos siguientes hacia fuera según las normales de los vértices
    let side = select(1.0, -1.0, (dot(rd, g) > 0.0) != leaving);
    let d0 = min(dot(p - v0, face.n0) * side, 0.0);
    let d1 = min(dot(p - v0 - e1, face.n1) * side, 0.0);
    let d2 = min(dot(p - v0 - e2, face.n2) * side, 0.0);
    ho = -side * (w.x * d0 * face.n0 + w.y * d1 * face.n1 + w.z * d2 * face.n2);
  }
  P.travelled += tHit;
  var cloud = 0.0;
  if (leaving) {
    // La luz que paseaba por dentro llega a la superficie. Si da con otro objeto metido en el sólido, se pierde
    if (obj + 1u != P.inside) { return false; }
    P.inside = 0u;
    P.left = true;
    var white: Surf;
    white.color = vec3f(1.0);
    white.rough = 1.0;
    white.opacity = 1.0;
    white.ior = 1.0001;
    white.ext = true;
    s = white;
    // Desde aquí se sombrea como un difuso blanco visto desde fuera: la cara mira hacia donde iba el rayo
    if (dot(rd, g) < 0.0) {
      g = -g;
      n = -n;
    }
    rd = -n;
  } else {
    if (P.left && !thin && s.x[X_SUBSURFACE] > 0.0 && dot(rd, g) > 0.0) {
      // Sale de un sólido y da por dentro con otro: estaban encajados. La luz sigue paseando por el segundo desde donde salió
      P.left = false;
      sinkInto(obj, s.color, s.radius);
      return true;
    }
    P.left = false;
    // La de un líquido es otra cosa: lo turbio que es
    if (s.ext && s.trans > 0.0 && obj != NONE && (data[S.objs + obj * OBJ_STRIDE + 31u] & 2u) != 0u) { cloud = s.x[X_SUBSURFACE] / max(1e-5, s.radius.y); }
    // La dispersión interior solo tiene sentido en un sólido cerrado, y tras un rebote difuso no se distingue
    if (thin || !P.specChain) { s.x[X_SUBSURFACE] = 0.0; }
  }
  let glassy = s.trans > 0.0 && s.metallic < 1.0;
  let back = dot(rd, g) > 0.0;
  let dense = glassy && !thin && obj != NONE;
  let weak = dense && (data[S.objs + obj * OBJ_STRIDE + 31u] & 2u) != 0u;
  if (weak && P.solid != 0u) {
    // El borde de un líquido dentro de la pared de su vaso: ahí no pasa nada, solo se apunta que al salir del vidrio estará el líquido
    P.liquid = select(obj + 1u, 0u, back);
    P.folds = 0u;
    P.liquidIor = s.ior;
    P.wet = s.sigma;
    P.murk = cloud;
    P.ro = p + g * (select(-2e-6, 2e-6, back) * (1.0 + maxc(abs(p))));
    P.through += tHit;
    return true;
  }
  if (weak && P.liquid == obj + 1u && (!back || P.folds > 0u) && (data[S.objs + obj * OBJ_STRIDE + 31u] & 4u) != 0u) {
    // Agua dentro de la misma agua: dos trozos que se solapan son uno. Solo se cuentan, para saber cuál es el último del que se sale
    P.folds = select(P.folds + 1u, P.folds - 1u, back);
    P.ro = p + g * (select(-2e-6, 2e-6, back) * (1.0 + maxc(abs(p))));
    P.through += tHit;
    return true;
  }
  // Lo que desvía y lo que refleja depende de lo que haya al otro lado: vidrio contra agua, mucho menos que contra aire
  let own = s.ior;
  if (dense) { s.ior /= select(1.0, P.liquidIor, !weak && P.liquid != 0u); }
  else if (!glassy && (P.solid != 0u || P.liquid != 0u)) { s.ior /= select(P.liquidIor, P.solidIor, P.solid != 0u); }
  let fg = select(g, -g, back);
  if (back && !glassy) { n = -n; }
  let wo = -rd;
  if (!glassy) {
    // Con normales suavizadas y relieve, la normal puede dar la espalda a quien mira: se endereza lo justo
    let c = dot(n, wo);
    if (c < 0.01) { n = normalize(n + wo * (0.01 - c)); }
  }
  if (P.roughened) {
    s.rough = max(s.rough, 0.32);
    s.x[X_COATROUGH] = max(s.x[X_COATROUGH], 0.32);
  }
  var t1 = tangentOf(n);
  let strand = s.ext && s.grain > 3.5 && s.aniso > 0.0;
  if (strand) {
    let c = cross(lengthwise, n);
    if (dot(c, c) > 1e-24) { t1 = normalize(c); }
  } else if (s.ext && s.aniso > 0.0) {
    // Reflejo alargado: el eje y del marco sigue a la hebra (un eje del objeto, o en círculo alrededor de su Z)
    var keep = false;
    if (obj != NONE && P.specChain) {
      let W = S.objs + obj * OBJ_STRIDE;
      var a: vec3f;
      if (s.grain < 2.5) { a = F3(W + 4u * u32(s.grain + 0.5)); }
      else {
        let q = mulRows4(W, toForm(pose, p));
        a = q.x * F3(W + 4u) - q.y * F3(W);
      }
      a = fromForm(pose, a);
      // Donde la veta casi sale de la superficie (la testa de una pletina) no marca ninguna dirección: el reflejo vuelve poco a poco a ser redondo
      let c = cross(a, n) / max(length(a), 1e-12);
      let cl = length(c);
      if (cl > 0.01) {
        t1 = c / cl;
        s.aniso *= smoothstep(0.01, 0.1, cl);
        keep = true;
      }
    }
    if (!keep) { s.aniso = 0.0; }
  }
  let t2 = cross(n, t1);
  let lw = vec3f(dot(wo, t1), dot(wo, t2), dot(wo, n));
  let wide = s.aniso;
  if (strand) { s.aniso = 0.0; }
  var b = prepareBsdf(s, abs(lw.z));
  if (strand) {
    b.strand = wide;
    b.off = clamp(2.0 * sample1D(pixel ^ 0x3c6ef372u, sample, DIM_HASH + 60u + P.depth) - 1.0, -0.9999, 0.9999);
    LOCK = strandOf(b, lw);
  }

  if (!P.covered) {
    P.covered = true;
    P.cov = 1.0;
    P.obj = obj + 1u;
    if (obj != NONE) {
      touched(HIT, dense);
      if (PASSES) {
        firstTouch(b, lw, n);
        askAround(pixel, sample, p + ho + fg * (2e-6 * (1.0 + maxc(abs(p)))), select(n, fg, dot(n, fg) <= 0.0));
      }
    }
  }
  if (!P.aovDone) {
    // Guía del filtro de ruido: el primer punto que no es un espejo ni un vidrio pulido
    let mirror = s.rough < 0.2 && (s.metallic > 0.5 || s.trans > 0.5);
    if (!mirror || P.depth >= 3u) {
      // Lo que brilla se guía por su luz: una pantalla encendida no es una cosa negra bajo un foco enorme
      P.alb = 1.0 - (1.0 - max(albedoOf(b), min(s.emit, vec3f(1.0)))) * clear;
      P.aovDone = true;
    } else if (P.depth == 0u) { P.alb = vec3f(1.0); }
    if (P.aovDone && P.depth > 0u && P.crossed && dot(rd, P.first) < BENT) {
      // Se ha torcido al cruzar un vidrio macizo: una gota, un vaso. Lo que se ve es el vidrio, no lo de detrás, que llega deshecho
      P.alb = vec3f(1.0);
    } else if (P.aovDone || P.depth == 0u) {
      P.nrm = n;
      P.dep = P.travelled;
    }
  }
  if (maxc(s.emit) > 0.0) {
    // A lo que brilla también se llega apuntando: se reparte (un líquido o lo que brilla menos que el cielo no están en la lista)
    var w = 1.0;
    if (obj != NONE && (data[S.objs + obj * OBJ_STRIDE + 31u] & 10u) == 0u) { w = glowShare(own0, P.through + tHit, dot(rd, g)); }
    if (GROUPS && obj != NONE) { owes(thingGroup(obj)); }
    addGlow(P.thr * s.emit * w, P.depth >= 2u && P.through >= 0.0);
  }

  let eps = 2e-6 * (1.0 + maxc(abs(p)));
  let dim = P.depth * DIM_PER_BOUNCE;
  P.chosen = obj != NONE && (data[S.objs + obj * OBJ_STRIDE + 31u] & 16u) != 0u;
  // ---- luz directa: de las luces, el entorno y lo que brilla, el sitio elegido por lo que daría aquí (emitters.wgsl)
  // (en un vidrio limpio no hay nada que iluminar: se sigue como si no estuviera)
  let prev0 = P.prev;
  let gain0 = P.prevGain;
  let lamps0 = P.lamps;
  if (!(glassy && s.trans >= 1.0 && s.metallic <= 0.0)) {
    var spot = Spot(p, n, fg, t1, t2, lw, P.thr);
    let k = aimFrom(&spot, &b, P.depth, pixel, sample);
    if (k.sum > 0.0) {
      let from0 = select(p - fg * eps, p + ho + fg * eps, k.side > 0.0);
      if (PASSES) { aimPart(b, lw, vec3f(dot(k.dir, t1), dot(k.dir, t2), dot(k.dir, n)), k.light / k.won * k.sum, k.sent); }
      ask(from0, k.dir, k.far, k.light / k.won * k.sum, k.kind | (select(P.solid, 0u, P.liquid != 0u) << 8u) | select(SH_LIGHT, SH_LIMIT, P.depth >= 1u) | shadePart(leaving) | select(0u, P.world << 27u, PICKY));
    }
  }

  // ---- por dónde sigue el camino
  let splits = glassy && !thin && s.ext && s.split > 0.0;
  var hue = P.wave;
  if (splits) {
    if (hue == 0.0) { hue = 400.0 + 300.0 * sample1D(pixel ^ 0x2b7e1516u, sample, DIM_PIXEL); }
    b.ior = iorAt(b.ior, s.split, hue);
  }
  let bs = sampleBsdf(b, lw, sample2D(pixel, sample, DIM_BSDF + dim), sample1D(pixel, sample, DIM_BSDF_LOBE + dim), thin);
  if (!bs.ok) { return false; }
  turned(b, lw, bs, leaving);
  if (PICKY && !(glassy && (bs.flags & TRANSMIT) != 0u && (bs.flags & SUBSURFACE) == 0u && s.rough <= SHEER_ROUGH)) { P.sheer = false; }
  var nd = normalize(t1 * bs.wi.x + t2 * bs.wi.y + n * bs.wi.z);
  P.thr *= bs.weight;
  let crosses = (bs.flags & TRANSMIT) != 0u;
  if (splits && P.wave == 0.0 && crosses && !(bs.pdf > 0.0)) {
    P.wave = hue;
    P.thr *= waveWeight(hue);
  }
  if ((S.flags & F_CAUSTICS) != 0u && glassy && !thin && crosses && !(bs.pdf > 0.0)) {
    // Con cáusticas, a lo que haya detrás de un vidrio macizo solo se llega así: la luz que encuentre cuenta entera
    // (y sin recortar: poca y muy viva es justo lo que se busca; −1 lo apunta)
    if (!P.lastDelta) { P.through = -1.0; }
    P.lastPdf = 0.0;
    P.lastDelta = true;
  } else if (glassy && crosses && !(bs.pdf > 0.0)) {
    // Cruza un vidrio: a efectos del reparto con la luz directa, sigue siendo el rayo del último rebote
    P.through += tHit;
    P.prev = prev0;
    P.prevGain = gain0;
    P.lamps = lamps0;
  } else {
    P.lastPdf = bs.pdf;
    P.lastDelta = !(bs.pdf > 0.0);
    P.through = 0.0;
  }
  if ((bs.flags & SUBSURFACE) != 0u) {
    sinkInto(obj, s.color, s.radius);
  }
  if ((bs.flags & SPECULAR) == 0u) {
    P.specChain = false;
    P.roughened = true;
  }
  var out = dot(nd, fg);
  if (out > 0.0 && !glassy && crosses) {
    // La normal suavizada decía «por detrás» y la cara dice «por delante»: se refleja en la cara
    nd -= 2.0 * out * fg;
    out = -out;
  }
  if (out > 0.0) { P.ro = p + ho + fg * eps; }
  else {
    // Atraviesa la superficie: el siguiente tramo sale por el otro lado
    if (!crosses) { return false; }
    // Dentro de un vidrio con color la luz se va tiñendo; al salir, deja de hacerlo, si no hay un líquido al otro lado
    if (glassy && !thin) {
      P.crossed = true;
      P.sigma = select(s.sigma, select(vec3f(0.0), P.wet, !weak && P.liquid != 0u), back);
      if (weak) {
        P.liquid = select(obj + 1u, 0u, back);
        P.folds = 0u;
        P.liquidIor = own;
        P.wet = s.sigma;
        P.murk = cloud;
      } else {
        P.solid = select(obj + 1u, 0u, back);
        P.solidIor = own;
      }
    }
    P.ro = p - fg * eps;
  }
  P.rd = nd;
  if (PICKY) { P.ray = select(select(RAY_DIFFUSE, RAY_REFLECTION, (bs.flags & (GLOSSY | SPECULAR)) != 0u), RAY_GLASS, crosses && !(bs.pdf > 0.0) && (bs.flags & SUBSURFACE) == 0u); }
  P.depth++;
  if (P.depth >= S.maxDepth) { return false; }
  // Ruleta rusa: los caminos que ya aportan poco se cortan al azar (y los que siguen pesan más)
  if (P.depth >= 3u) {
    let q = clamp(maxc(P.thr), 0.05, 0.95);
    if (sample1D(pixel, sample, DIM_HASH + 20u + P.depth) >= q) { return false; }
    P.thr /= q;
  }
  return maxc(P.thr) > 0.0;
}

/// El grupo del primer sol que haya
fn sunGroup() -> u32 {
  for (var i = 0u; i < S.nLights; i++) { if (lightType(S.lights + i * LIGHT_STRIDE) == L_SUN) { return lampGroup(i); } }
  return skyGroup();
}
/// El camino acaba en el fondo tras cruzar vidrio: no tapa más que lo que el vidrio se queda
fn seeThrough(what: f32) {
  P.cov = 1.0 - lum(P.thr);
  P.seen = vec4f(P.thr, what);
}
fn reel() -> bool { return (S.flags & F_REEL) != 0u; }
/// Lo que lleva sumado el píxel de este hilo
struct Sum {
  colA: vec3f, colB: vec3f, alb: vec3f, nrm: vec3f, lit: vec3f, open: vec3f, back: vec3f,
  dep: f32, lum2: f32, alpha: f32, obj: u32,
  // Lleva la primera muestra del píxel, que es la que dice de quién es
  first: bool,
  // Con F_REEL: cuántas muestras han dado en ese objeto, y si se ha sabido cuál es en esta orden y no en otra anterior
  same: u32, fresh: bool,
  // Y a qué distancia está lo que se ve, según la mayoría (ver `vote`)
  far: f32, votes: f32,
  // Tramos recorridos: lo que ha costado
  steps: u32,
  // Y las muestras hechas
  shots: u32,
  // Lo que se ve del fondo, por color, y qué parte de ello está en algo que recoge sombras
  seen: vec3f, caught: f32,
}
var<private> SUM: Sum;
/// Lo primero que toca un camino: triángulo, en qué punto de él y qué copia es, con un bit si es de vidrio macizo. Con F_REEL, el píxel se queda con el
/// de la primera muestra que dé en algo
struct Touch { tri: u32, uv: vec2f, mark: u32 }
var<private> NOW: Touch;
var<private> TOUCH: Touch;
fn touched(h: Hit, solid: bool) { NOW = Touch(h.tri, vec2f(h.u, h.v), ((h.copy + 1u) << 1u) | select(0u, 1u, solid)); }

/// La distancia en la que coinciden más muestras. La media no sirve para seguir lo que hay detrás de un cristal: con que una de cada diez se refleje
/// en él, sale un sitio en el que no hay nada
fn vote(d: f32) {
  if (SUM.votes > 0.0 && abs(d - SUM.far) < 0.02 * SUM.far) {
    SUM.votes += 1.0;
    SUM.far += (d - SUM.far) / SUM.votes;
  } else if (SUM.votes > 0.0) { SUM.votes -= 1.0; }
  else {
    SUM.votes = 1.0;
    SUM.far = d;
  }
}
/// Suma en él la muestra que acaba de terminar. `first`: el rayo con el que salió
fn count(s: u32, first: vec3f) {
  SUM.shots++;
  if (DARK && (S.flags & F_FISH) != 0u) {
    // Negro, o nada si la imagen es transparente
    P.cov = select(1.0, 0.0, (S.flags & F_SHEER) != 0u);
    P.rad = vec3f(0.0);
    P.lit = vec3f(0.0);
    P.open = vec3f(0.0);
  }
  // Con aire por medio puede llegar luz de una muestra que no tapa nada: cuenta igual
  if (P.cov > 0.0 || (PICKY && P.cov < 0.0) || (HAZE && maxc(P.rad) > 0.0)) {
    SUM.alpha += P.cov;
    // Una muestra rota (NaN o infinito) no debe estropear el píxel: cuenta como negra
    if (finite(P.rad.x + P.rad.y + P.rad.z)) {
      if ((s & 1u) == 0u) { SUM.colA += P.rad; } else { SUM.colB += P.rad; }
      let l = lum(P.rad);
      SUM.lum2 += l * l;
    }
    SUM.alb += P.alb;
    SUM.nrm += P.nrm;
    SUM.dep += P.dep;
    if (!reel()) {
      if (s == 0u) {
        SUM.obj = P.obj;
        SUM.first = true;
      }
    } else {
      if (P.cov > 1e-3) { vote(P.dep / P.cov); }
      if (P.obj != 0u && SUM.obj == 0u) {
        SUM.obj = P.obj;
        SUM.fresh = true;
        TOUCH = NOW;
      }
      if (P.obj != 0u && P.obj == SUM.obj) { SUM.same++; }
    }
  }
  if (PICKY) {
    let back = select(vec3f(max(0.0, 1.0 - P.cov)), P.seen.xyz, P.seen.w > 0.0);
    SUM.seen += back;
    if (P.world != 0u || P.ground || P.seen.w > 1.5) { SUM.caught += lum(back); }
  }
  if (P.cov < 1.0) {
    // Lo que recoge sombras no sale, pero en un vídeo hay que saber dónde está para seguirlas
    if (PICKY && reel() && P.world != 0u) { vote(P.dep); }
    // El fondo: con aire por medio, solo la parte que no tapa
    SUM.lit += P.lit;
    if (P.ground && finite(P.rad.x + P.rad.y + P.rad.z)) { SUM.lit += P.rad; }
    SUM.open += P.open;
    if ((S.flags & F_BACK) != 0u) { SUM.back += skyFrom(S.eye, first) * (1.0 - P.cov); }
  }
}

fn add3(o: u32, v: vec3f) {
  if (all(v == vec3f(0.0))) { return; }
  film[o] += v.x;
  film[o + 1u] += v.y;
  film[o + 2u] += v.z;
}
/// Una imagen que tarda va en varias órdenes: lo que ya se sabe del píxel por las de antes
fn recall(i: u32) {
  if (!reel() || T.s0 == T.first) { return; }
  SUM.obj = u32(film[i * FILM_STRIDE + 21u]);
  let at = S.width * S.height * FILM_STRIDE + i * TOUCH_STRIDE;
  SUM.votes = film[at + 6u];
  SUM.far = film[i * FILM_STRIDE + 12u];
}
/// El píxel que va en el puesto `n` de la lista, en las órdenes que solo hacen los de ella (T.x1 = 0). Va detrás de lo que lleve la película: en una imagen por
/// partes, 78 números más por píxel
fn listed(n: u32) -> u32 { return u32(film[S.width * S.height * (FILM_STRIDE + select(apartStride() + select(0u, SEEN_STRIDE, PICKY), TOUCH_STRIDE, reel())) + n]); }
/// Detrás de la película y de las partes, si hay algo que no todos los rayos ven: qué parte del fondo que se ve recoge sombras, y cuánto se ve de él, por color
const SEEN_STRIDE = 4u;
/// Deja lo sumado en la película. Cada píxel lo lleva un solo hilo en cada orden: no hay dos que escriban a la vez
fn putDown(i: u32) {
  let o = i * FILM_STRIDE;
  add3(o, SUM.colA);
  add3(o + 3u, SUM.colB);
  add3(o + 6u, SUM.alb);
  add3(o + 9u, SUM.nrm);
  film[o + 12u] = select(film[o + 12u] + SUM.dep, SUM.far, reel());
  film[o + 13u] += SUM.lum2;
  film[o + 14u] += SUM.alpha;
  add3(o + 15u, SUM.lit);
  add3(o + 18u, SUM.open);
  if (!reel()) { if (SUM.first) { film[o + 21u] = f32(SUM.obj); } }
  else {
    // Números enteros de menos de 24 bits: caben justos en un real
    let opening = T.s0 == T.first;
    let at = S.width * S.height * FILM_STRIDE + i * TOUCH_STRIDE;
    if (opening || SUM.fresh) {
      let q = vec2u(clamp(TOUCH.uv, vec2f(0.0), vec2f(1.0)) * 4095.0 + 0.5);
      film[o + 21u] = f32(SUM.obj);
      film[at] = select(-1.0, f32(TOUCH.tri), SUM.fresh && TOUCH.tri < 16777216u);
      film[at + 1u] = f32((q.x << 12u) | q.y);
      film[at + 2u] = f32(TOUCH.mark);
      film[at + 3u] = f32(SUM.same);
    } else { film[at + 3u] += f32(SUM.same); }
    film[at + 4u] = f32(SUM.shots) + select(film[at + 4u], 0.0, opening);
    film[at + 5u] = f32(SUM.steps) + select(film[at + 5u], 0.0, opening);
    film[at + 6u] = SUM.votes;
  }
  add3(o + 22u, SUM.back);
  if (PICKY) {
    // En un vídeo, detrás de la lista
    let e = S.width * S.height * (FILM_STRIDE + select(apartStride(), TOUCH_STRIDE + 1u, reel())) + i * SEEN_STRIDE;
    film[e] += SUM.caught;
    add3(e + 1u, SUM.seen);
  }
  SUM = Sum();
}
