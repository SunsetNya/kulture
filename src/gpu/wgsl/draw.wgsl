// El dibujante: la escena como un dibujo animado, con manchas planas y línea de tinta. No sigue la luz: de cada punto mira un tono (luz, sombra) con un
// corte limpio, y la tinta sale de donde una cosa tapa a otra. Se trabaja sobre una rejilla fina, por franjas de la imagen:
//   paint: un rayo por punto, su tono y qué hay (pieza, región, distancia, hacia dónde mira); mend quita los que se cuelan por los vértices
//   edge: mira el punto de al lado; donde hay un salto deja una marca con el grosor que pide: cuanto mayor el salto, más. Por eso la línea acaba en punta. calm las
//   repasa (fuera las sueltas, y sin sacudidas) y plant las deja listas
//   reach: lleva a cada punto la marca que más lo cubre, a saltos cada vez más cortos. ink: si la suya lo cubre, es tinta
//   settle: junta los puntos en píxeles
// Quien lo lleva es src/draw/draw.ts.

struct Sheet {
  // Hacia la luz, y cuánto se difumina el corte entre luz y sombra
  sun: vec3f, soft: f32,
  // Lo que tiñe todo (de noche, azul), y puntos por píxel en cada eje
  tint: vec3f, fine: u32,
  // De dónde viene el filo de luz, y su fuerza
  rim: vec3f, rimForce: f32,
  // Lo que tiñe además las sombras; y lo que se despega el rayo de sombra, en metros
  dusk: vec3f, lift: f32,
  // Grosor de la línea en píxeles; coseno del pliegue que lleva línea; a cuántos grosores de salto llega entera; y a qué distancia mide lo suyo (0: igual a cualquiera)
  line: f32, crease: f32, reach: f32, near: f32,
  // La franja: primera fila de la rejilla, filas y columnas; y la primera fila de píxeles de esta franja
  gy: u32, gh: u32, gw: u32, py: u32,
}
@group(0) @binding(8) var<storage, read> pen: array<u32>;
@group(0) @binding(9) var<uniform> D: Sheet;
/// Un punto de la rejilla: su color en medias precisiones (dos palabras; en la cuarta media, si es tinta, la distancia de quien la lleva), qué es, a qué distancia y hacia dónde mira
struct Mark { rg: u32, b: u32, id: u32, far: f32, n: u32 }
@group(0) @binding(10) var<storage, read_write> dots: array<Mark>;
/// Lo que se sabe de la tinta en cada punto: si es un borde, cuánto llega su línea (en puntos) y de quién es; y de qué borde es la que más lo cubre, por turnos en
/// `a` y en `b` (su sitio en la rejilla; NOBODY, ninguno)
struct Seed { wide: f32, owner: u32, a: u32, b: u32 }
@group(0) @binding(11) var<storage, read_write> seeds: array<Seed>;

// Pluma de una ranura (PEN_STRIDE palabras, en el orden de PEN en src/draw/draw.ts). `pen` empieza con dos palabras por objeto: dónde empiezan las suyas y dónde las
// regiones de sus triángulos (0: no lleva)
const PEN_STRIDE = 40u;
const FLAT = 1u;
const UNSHADED = 2u;
const NOBODY = 0xffffffffu;
fn pf(i: u32) -> f32 { return bitcast<f32>(pen[i]); }
fn pf3(i: u32) -> vec3f { return vec3f(pf(i), pf(i + 1u), pf(i + 2u)); }
fn penOf(id: u32) -> u32 { return pen[(id & 0xffffu) * 2u] + ((id >> 16u) & 0xffu) * PEN_STRIDE; }

// El color, en medias precisiones: un tono plano sale exacto en 8 bits, y cabe lo que brilla
fn packRG(c: vec3f) -> u32 { return pack2x16float(min(c.xy, vec2f(65000.0))); }
fn packB(c: vec3f, inked: f32) -> u32 { return pack2x16float(vec2f(min(c.z, 65000.0), inked)); }

struct Sight { ro: vec3f, rd: vec3f }
fn sightAt(gx: f32, gy: f32) -> Sight {
  let u = gx / f32(D.gw) * 2.0 - 1.0 + S.shift.x;
  let v = 1.0 - gy / (f32(S.height) * f32(D.fine)) * 2.0 + S.shift.y;
  let r = unbentBy(S.bend, vec2f(S.tanX * u, S.tanY * v));
  let side = S.right * r.x + S.up * r.y;
  if ((S.flags & F_ORTHO) != 0u) { return Sight(S.eye + side, S.fwd); }
  return Sight(S.eye, normalize(S.fwd + side));
}

@compute @workgroup_size(8, 8)
fn paint(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let gy = i32(D.gy) + i32(id.y);
  let eye = sightAt(f32(id.x) + 0.5, f32(gy) + 0.5);
  var ro = eye.ro;
  var gone = 0.0;
  for (var pass0 = 0u; pass0 < 12u; pass0++) {
    let h = intersect(ro, eye.rd, FAR);
    if (h.tri == NONE) { break; }
    let hit = strike(h);
    FOOT = ((gone + h.t) * S.pixelAngle + S.pixelWidth) / f32(D.fine);
    let worn = dress(hit);
    let step0 = 2e-6 * (1.0 + maxc(abs(hit.p)));
    if (worn.s.opacity < 0.5) {
      // Un hueco: se sigue mirando por detrás
      ro = hit.p + eye.rd * max(step0, 1e-5);
      gone += h.t;
      continue;
    }
    var g = hit.g;
    var n = worn.n;
    if (dot(eye.rd, g) > 0.0) {
      g = -g;
      n = -n;
    }
    let slot = (hit.face.word >> 16u) & 0xffu;
    let o = pen[hit.obj * 2u] + slot * PEN_STRIDE;
    let marks = pen[hit.obj * 2u + 1u];
    var part = 0u;
    if (marks != 0u) {
      let t = numberAt(hit.face.tri) - data[S.objs + hit.obj * OBJ_STRIDE + 33u];
      part = (pen[marks + (t >> 2u)] >> ((t & 3u) * 8u)) & 0xffu;
    }
    let kind = pen[o + 20u];
    var c = worn.s.color;
    if ((kind & FLAT) == 0u) {
      let nl = dot(n, D.sun);
      let edge = pf(o + 3u);
      var lit = smoothstep(edge - D.soft, edge + D.soft, nl);
      if (lit > 0.0 && (kind & UNSHADED) == 0u) {
        // La sombra que da una cosa sobre otra: también con el corte limpio
        if (dot(g, D.sun) <= 0.0) { lit = 0.0; }
        else { lit *= maxc(visibility(hit.p + g * D.lift + D.sun * D.lift, D.sun, FAR, false, 0u)); }
      }
      let half0 = normalize(D.sun - eye.rd);
      let shine0 = smoothstep(-D.soft, D.soft, dot(n, half0) - pf(o + 11u));
      let bright = mix(c, c * pf3(o + 8u), shine0);
      var dark = c * pf3(o) * D.dusk;
      let deep = pf(o + 7u);
      if (deep > -1.5) { dark = mix(c * pf3(o + 4u) * D.dusk, dark, smoothstep(deep - D.soft, deep + D.soft, nl)); }
      c = mix(dark, bright, lit);
      // El filo de luz: solo en el borde de lo que se ve, y del lado de donde viene
      let wide = pf(o + 15u);
      if (wide > 0.0 && D.rimForce > 0.0) {
        let edge0 = 1.0 - abs(dot(n, eye.rd));
        let side = dot(n, D.rim);
        let on = smoothstep(-D.soft, D.soft, edge0 - (1.0 - wide)) * smoothstep(-D.soft, D.soft, side - 0.15);
        c = mix(c, pf3(o + 12u), on * D.rimForce);
      }
    }
    c = c * D.tint + worn.s.emit;
    dots[at] = Mark(packRG(c), packB(c, 0.0), hit.obj | (slot << 16u) | (part << 24u), gone + h.t, octEncode(n));
    return;
  }
  dots[at] = Mark(0u, 0u, NOBODY, FAR, 0u);
}

fn same(a: Mark, b: Mark) -> bool { return a.id == b.id && a.rg == b.rg && a.b == b.b; }
/// ¿Está este punto lejos de la recta que va de un vecino al de enfrente? Con holgura: en una superficie de canto, la distancia cambia deprisa
fn astray(me: f32, a: f32, b: f32) -> bool { return abs(me - 0.5 * (a + b)) > 4.0 * abs(a - b) + 1e-3 * min(a, b); }
/// ¿Es una rendija? A un lado y a otro sigue la misma superficie, y por aquí se ve más lejos: la junta de dos triángulos, cuando cae a lo largo de una fila de puntos
fn crack(me: Mark, a: Mark, b: Mark) -> bool {
  return a.id == b.id && a.id != NOBODY && me.far > max(a.far, b.far) && astray(me.far, a.far, b.far) && dot(octDecode(a.n), octDecode(b.n)) > 0.995;
}
/// Un punto que no casa con sus cuatro vecinos, que entre ellos sí: un rayo que se ha colado por la junta de dos triángulos y ha dado en otra cosa, o en el otro
/// lado de la misma. Vale lo que el de al lado. Pueden ser dos seguidos, así que se mira también uno más allá
@compute @workgroup_size(8, 8)
fn mend(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < 2u || id.y < 2u || id.x + 2u >= D.gw || id.y + 2u >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let me = dots[at];
  if (crack(me, dots[at - D.gw], dots[at + D.gw])) {
    dots[at] = dots[at - D.gw];
    return;
  }
  if (crack(me, dots[at - 1u], dots[at + 1u])) {
    dots[at] = dots[at - 1u];
    return;
  }
  for (var r = 1u; r <= 2u; r++) {
    let a = dots[at - r];
    let b = dots[at + r];
    let c = dots[at - r * D.gw];
    let d = dots[at + r * D.gw];
    if (!(same(a, b) && same(a, c) && same(a, d))) { continue; }
    if (!same(me, a) || (a.id != NOBODY && astray(me.far, a.far, b.far) && astray(me.far, c.far, d.far))) {
      dots[at] = a;
      return;
    }
  }
}

/// Cuánta línea (0 a 1, en partes de la suya) pide el paso de un punto al de al lado, que está más lejos: `gap` es lo que hay de verdad entre los dos, en metros
fn jumpOf(a: Mark, b: Mark, gap: f32, mm: f32) -> f32 {
  if (b.id == NOBODY) { return 1.0; }
  let o = penOf(a.id);
  let hop = clamp(gap / (D.reach * mm), 0.0, 1.0);
  if ((a.id & 0xffffu) != (b.id & 0xffffu)) {
    // Entre dos piezas siempre hay línea; donde se tocan, más fina. Lo que va pegado encima de otra cosa (un ojo, un trazo) no lleva contorno
    if (pf(penOf(b.id) + 19u) <= 0.0 && gap < 4.0 * mm) { return 0.0; }
    return max(hop, pf(o + 22u));
  }
  if (a.id != b.id) { return max(hop, pf(o + 21u)); }
  if (dot(octDecode(a.n), octDecode(b.n)) < D.crease) { return max(hop, 0.55); }
  // En la misma pieza, solo si de verdad pasa por delante
  return select(0.0, hop, hop > 0.05);
}

/// Los bordes: donde este punto pasa por delante de alguno de sus vecinos
@compute @workgroup_size(8, 8)
fn edge(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  var me = dots[at];
  var best = 0.0;
  if (me.id != NOBODY) {
    let mm = max(1e-6, (me.far * S.pixelAngle + S.pixelWidth) * D.line);
    for (var k = 0u; k < 4u; k++) {
      let d = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[k];
      let q = vec2i(id.xy) + d;
      if (!inGrid(q)) { continue; }
      let it = dots[u32(q.y) * D.gw + u32(q.x)];
      // La marca la pone el de delante
      if (it.id != NOBODY && it.far < me.far) { continue; }
      // Lo que se aleja de un punto al siguiente por ir de canto no es un salto: se mira cuánto venía cambiando por el otro lado
      let o = vec2i(id.xy) - d;
      var slope = 0.0;
      if (inGrid(o)) {
        let was = dots[u32(o.y) * D.gw + u32(o.x)];
        if (was.id == me.id) { slope = abs(me.far - was.far); }
      }
      let gap = max(0.0, it.far - me.far - 2.5 * slope);
      let other = it.id == NOBODY || ((it.id & 0xffffu) != (me.id & 0xffffu) && gap > D.reach * mm);
      if (other && pf(penOf(me.id) + 19u) <= 0.0) {
        // Algo pintado encima llega hasta el borde: la línea es de lo que tiene debajo, que está un poco más adentro
        var painted = false;
        for (var i = 1; i < 8 * i32(D.fine); i++) {
          let u = vec2i(id.xy) - d * i;
          if (!inGrid(u)) { break; }
          let under = dots[u32(u.y) * D.gw + u32(u.x)];
          if (under.id == NOBODY || abs(under.far - me.far) > 4.0 * D.reach * mm) { break; }
          if (pf(penOf(under.id) + 19u) > 0.0) {
            // Y si al otro lado sigue lo mismo, a la misma altura, no hay borde: es pintura sobre la piel, por mucho que de cerca se le vea el canto
            painted = (it.id & 0xffffu) == (under.id & 0xffffu) && abs(it.far - under.far) <= 4.0 * D.reach * mm;
            if (!painted) { me.id = under.id; }
            break;
          }
        }
        if (painted) { continue; }
      }
      best = max(best, jumpOf(me, it, gap, mm));
    }
  }
  // De cerca la línea es más gruesa y de lejos más fina, sin llegar a hacerlo del todo
  let size = select(1.0, clamp(pow(D.near / me.far, 0.5), 0.45, 1.8), D.near > 0.0 && me.id != NOBODY);
  var wide = 0.0;
  if (best > 0.0) { wide = D.line * f32(D.fine) * pf(penOf(me.id) + 19u) * best * size; }
  seeds[at] = Seed(wide, me.id, 0u, 0u);
}

fn inGrid(q: vec2i) -> bool { return q.x >= 0 && q.y >= 0 && q.x < i32(D.gw) && q.y < i32(D.gh); }
/// ¿Hay algo ahí, y no más lejos que eso?
fn solid(q: vec2i, limit: f32) -> bool {
  if (!inGrid(q)) { return true; }
  let m = dots[u32(q.y) * D.gw + u32(q.x)];
  return m.id != NOBODY && m.far < limit;
}
/// Lo ancho que es lo que hay desde este punto de su borde, en puntos: lo que se puede andar hacia dentro antes de caer a lo de detrás, de frente y en diagonal. En el borde de
/// algo grande es mucho; junto a una punta, muy poco. Da igual que sean varias piezas juntas. Se deja de contar en `most`
fn breadth(id: vec2i, limit: f32, most: f32) -> f32 {
  // Hacia dentro: hacia donde hay más
  let r = i32(D.fine) + 1;
  var into = vec2f(0.0);
  var many = 0;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      if (solid(id + vec2i(i, j), limit)) {
        into += vec2f(f32(i), f32(j));
        many++;
      }
    }
  }
  let all = (2 * r + 1) * (2 * r + 1);
  // Por todas partes: un pliegue, que no se estrecha. Por casi ninguna: la punta misma
  if (many * 20 > all * 19) { return most; }
  if (many * 5 < all || length(into) < 1e-3) { return 1.0; }
  into = normalize(into);
  var least = most;
  for (var k = -1; k <= 1; k++) {
    let c = select(1.0, 0.7071, k != 0);
    let s = 0.7071 * f32(k);
    let d = vec2f(into.x * c - into.y * s, into.x * s + into.y * c);
    var n = 2.0;
    loop {
      if (n >= least || !solid(id + vec2i(round(d * n)), limit)) { break; }
      n += 1.0;
    }
    least = min(least, n);
  }
  return least;
}
/// Una marca suelta es un rayo colado, no un borde: fuera. Y donde la pieza se estrecha, la línea también, y acaba en punta. Lo que sale se deja en `b`
@compute @workgroup_size(8, 8)
fn calm(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let wide = seeds[at].wide;
  if (!(wide > 0.0)) { return; }
  let r = i32(D.fine) + 1;
  var many = 0;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let q = vec2i(id.xy) + vec2i(i, j);
      if (inGrid(q) && seeds[u32(q.y) * D.gw + u32(q.x)].wide != 0.0) { many++; }
    }
  }
  if (many < 2 * r) { return; }
  let most = 1.2 * wide;
  let me = dots[at];
  let limit = me.far + 2.0 * D.reach * max(1e-6, (me.far * S.pixelAngle + S.pixelWidth) * D.line);
  seeds[at].b = bitcast<u32>(wide * clamp(breadth(vec2i(id.xy), limit, most) / most, 0.1, 1.0));
}
/// El grosor de cada marca es la media de las de alrededor del mismo dueño: sin ella la línea hace cuentas de collar y cambia de golpe; y si contaran las de otros, el contorno
/// se quedaría a trozos allí donde hay un pliegue fino al lado. Y cada una empieza cubriéndose a sí misma
@compute @workgroup_size(8, 8)
fn plant(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let mine = bitcast<f32>(seeds[at].b);
  if (mine == 0.0) {
    seeds[at].wide = 0.0;
    seeds[at].a = NOBODY;
    return;
  }
  let r = clamp(i32(D.line * f32(D.fine) * 0.6), 3, 18);
  var sum = 0.0;
  var many = 0.0;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let q = vec2i(id.xy) + vec2i(i, j);
      if (!inGrid(q)) { continue; }
      let n = u32(q.y) * D.gw + u32(q.x);
      let w = bitcast<f32>(seeds[n].b);
      if (w != 0.0 && seeds[n].owner == seeds[at].owner) {
        let k = 1.0 - length(vec2f(f32(i), f32(j))) / (f32(r) + 1.0);
        if (k > 0.0) {
          sum += k * w;
          many += k;
        }
      }
    }
  }
  seeds[at].wide = sum / many;
  seeds[at].a = at;
}

/// Cuánto entra este punto en la línea de ese borde: positivo, dentro. Por fuera de la pieza la línea va entera y por dentro algo menos, para no comerse lo fino; y del lado de
/// la sombra engorda. Lo que está claramente delante de ese borde lo tapa, y a su línea con él: si no, donde un mechón pasa sobre otro queda un grumo. `near0`: a qué distancia
/// está este punto. En la misma pieza se deja lo que se acerca una superficie que da la vuelta, de cinco centímetros de radio
fn hold(p: vec2f, id: u32, near0: f32, seed: u32) -> f32 {
  let s = seeds[seed];
  let off = p - vec2f(f32(seed % D.gw), f32(seed / D.gw));
  let far = length(off);
  if (far < 0.5) { return s.wide; }
  let mm = max(1e-6, near0 * S.pixelAngle + S.pixelWidth);
  let room = select(4.0 * D.reach * D.line * mm, sqrt(0.1 * mm * far / f32(D.fine)), id == s.owner);
  if (dots[seed].far - near0 > max(room, D.reach * D.line * mm)) { return -1e9; }
  let within = id == s.owner;
  let shade2 = vec2f(-dot(D.sun, S.right), dot(D.sun, S.up));
  let lean = 1.0 + 0.3 * dot(off / far, shade2) * select(1.0, -1.0, within);
  return s.wide * 1.35 * select(1.0, 0.62, within) * lean - far;
}
/// Un paso del reparto: de los que están a `T.s0` puntos, la marca que más cubre a este. `T.s1`: en qué turno está
@compute @workgroup_size(8, 8)
fn reach(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let p = vec2f(id.xy);
  let mine = dots[at].id;
  let near0 = dots[at].far;
  let odd = T.s1 == 1u;
  var best = select(seeds[at].a, seeds[at].b, odd);
  var most = -1e9;
  if (best != NOBODY) { most = hold(p, mine, near0, best); }
  let r = i32(T.s0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let q = vec2i(id.xy) + vec2i(i, j) * r;
      if ((i == 0 && j == 0) || q.x < 0 || q.y < 0 || q.x >= i32(D.gw) || q.y >= i32(D.gh)) { continue; }
      let n = u32(q.y) * D.gw + u32(q.x);
      let s = select(seeds[n].a, seeds[n].b, odd);
      if (s == NOBODY) { continue; }
      let h = hold(p, mine, near0, s);
      if (h > most) {
        most = h;
        best = s;
      }
    }
  }
  if (odd) { seeds[at].a = best; } else { seeds[at].b = best; }
}

@compute @workgroup_size(8, 8)
fn ink(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= D.gw || id.y >= D.gh) { return; }
  let at = id.y * D.gw + id.x;
  let s = select(seeds[at].a, seeds[at].b, T.s1 == 1u);
  if (s == NOBODY || hold(vec2f(id.xy), dots[at].id, dots[at].far, s) <= 0.0) { return; }
  let c = pf3(penOf(seeds[s].owner) + 16u) * D.tint;
  dots[at].rg = packRG(c);
  // Está donde la pieza que rodea: quien revela la imagen después lo necesita
  dots[at].b = packB(c, clamp(dots[s].far, 1e-3, 65000.0));
}

/// Cada píxel junta los puntos de su alrededor, con más peso los del centro: un borde sin escalones y sin emborronarse
@compute @workgroup_size(8, 8)
fn settle(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.x1 || id.y >= T.y1) { return; }
  let fine = i32(D.fine);
  let y = D.py + id.y;
  var sum = vec3f(0.0);
  var cover = 0.0;
  var all = 0.0;
  let half0 = 0.5 * f32(fine);
  for (var j = -1; j <= fine; j++) {
    for (var i = -1; i <= fine; i++) {
      let gx = i32(id.x) * fine + i;
      let row = i32(y) * fine + j - i32(D.gy);
      if (gx < 0 || gx >= i32(D.gw) || row < 0 || row >= i32(D.gh)) { continue; }
      let d = abs(vec2f(f32(i), f32(j)) + 0.5 - half0) / (half0 + 1.0);
      let w = (1.0 - d.x) * (1.0 - d.y) + 0.35;
      let it = dots[u32(row) * D.gw + u32(gx)];
      all += w;
      let b = unpack2x16float(it.b);
      // Donde no hay nada, solo cuenta la tinta que ha caído fuera
      if (it.id == NOBODY && b.y == 0.0) { continue; }
      cover += w;
      sum += vec3f(unpack2x16float(it.rg), b.x) * w;
    }
  }
  let o = (y * S.width + id.x) * 4u;
  film[o] = sum.x / all;
  film[o + 1u] = sum.y / all;
  film[o + 2u] = sum.z / all;
  film[o + 3u] = cover / all;
}

/// De qué está hecho cada píxel, para quien revela la imagen después (finish.wgsl): lo de delante (su color por lo que tapa, y cuánto tapa), a qué distancia está, y a cuál
/// está lo que asoma por detrás. La tinta está donde la pieza que rodea. Va en la película detrás del color, seis números por píxel, con los mismos pesos
@compute @workgroup_size(8, 8)
fn peel(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.x1 || id.y >= T.y1) { return; }
  let fine = i32(D.fine);
  let y = D.py + id.y;
  let half0 = 0.5 * f32(fine);
  var near0 = FAR;
  var far0 = 0.0;
  var front = vec4f(0.0);
  var behind = 0.0;
  var all = 0.0;
  // Lo que se junta es la inversa de la distancia, que es lo que cambia por igual a lo largo de la imagen
  var nigh = vec2f(0.0);
  for (var turn = 0; turn < 2; turn++) {
    // Con menos de un tres por ciento de diferencia es la misma superficie, vista de canto
    let cut = select(FAR, sqrt(near0) * sqrt(far0), far0 > 1.03 * near0);
    for (var j = -1; j <= fine; j++) {
      for (var i = -1; i <= fine; i++) {
        let gx = i32(id.x) * fine + i;
        let row = i32(y) * fine + j - i32(D.gy);
        if (gx < 0 || gx >= i32(D.gw) || row < 0 || row >= i32(D.gh)) { continue; }
        let it = dots[u32(row) * D.gw + u32(gx)];
        let b = unpack2x16float(it.b);
        let d = abs(vec2f(f32(i), f32(j)) + 0.5 - half0) / (half0 + 1.0);
        let w = (1.0 - d.x) * (1.0 - d.y) + 0.35;
        if (turn == 1) { all += w; }
        if (it.id == NOBODY && b.y == 0.0) { continue; }
        let far = select(it.far, b.y, b.y > 0.0);
        if (turn == 0) {
          near0 = min(near0, far);
          far0 = max(far0, far);
        } else if (far <= cut) {
          front += vec4f(unpack2x16float(it.rg), b.x, 1.0) * w;
          nigh.x += w / far;
        } else {
          behind += w;
          nigh.y += w / far;
        }
      }
    }
  }
  let o = S.width * S.height * 4u + (y * S.width + id.x) * 6u;
  for (var c = 0u; c < 4u; c++) { film[o + c] = front[c] / all; }
  film[o + 4u] = select(FAR, front.w / nigh.x, nigh.x > 0.0);
  film[o + 5u] = select(FAR, behind / nigh.y, nigh.y > 0.0);
}
