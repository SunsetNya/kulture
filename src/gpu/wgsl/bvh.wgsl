// Recorrido del árbol de cajas. Cada nodo guarda las cajas de sus dos hijos: una lectura decide por dónde seguir. Con las unidades de trazado de la
// tarjeta, en vez de este archivo va rays.wgsl, que da las mismas funciones.

const LEAF = 0x80000000u;
const STACK_SIZE = 72u;

struct Ray { o: vec3f, d: vec3f, inv: vec3f }
/// El rayo visto desde dentro de una copia. No cambia de largo: t vale lo mismo dentro y fuera
fn intoCopy(at: u32, ro: vec3f, d: vec3f) -> Ray {
  if (MOTION) {
    let pose = bitcast<u32>(nodes[at + 5u].w) >> 1u;
    if (pose != 0u) {
      let w = poseAt(pose);
      let p = ro - w.c;
      let q = vec3f(dot(w.i0, d), dot(w.i1, d), dot(w.i2, d));
      return Ray(vec3f(dot(w.i0, p), dot(w.i1, p), dot(w.i2, p)), q, safeInv(q));
    }
  }
  let a = nodes[at];
  let b = nodes[at + 1u];
  let c = nodes[at + 2u];
  let p = ro - vec3f(a.w, b.w, c.w);
  let q = vec3f(dot(a.xyz, d), dot(b.xyz, d), dot(c.xyz, d));
  return Ray(vec3f(dot(a.xyz, p), dot(b.xyz, p), dot(c.xyz, p)), q, safeInv(q));
}

/// Triángulo i: devuelve (t, u, v) o t < 0 si no lo toca dentro de (tMin, tMax).
/// La holgura en los bordes cierra las rendijas que deja el redondeo entre triángulos vecinos.
fn hitTri(i: u32, ro: vec3f, d: vec3f, tMin: f32, tMax: f32) -> vec3f {
  var v0 = tris[i * 3u].xyz;
  var e1 = tris[i * 3u + 1u].xyz;
  var e2 = tris[i * 3u + 2u].xyz;
  if (MOTION && i >= S.bent) {
    let b = bentTri(i);
    v0 = b[0];
    e1 = b[1];
    e2 = b[2];
  }
  let p = cross(d, e2);
  let det = dot(e1, p);
  let inv = 1.0 / det;
  let s = ro - v0;
  let u = dot(s, p) * inv;
  let q = cross(s, e1);
  let v = dot(d, q) * inv;
  let t = dot(e2, q) * inv;
  const E = 1e-6;
  if (det != 0.0 && u >= -E && v >= -E && u + v <= 1.0 + E && t > tMin && t < tMax) { return vec3f(t, u, v); }
  return vec3f(-1.0, 0.0, 0.0);
}

var<private> stack: array<u32, STACK_SIZE>;

fn intersect(ro: vec3f, d: vec3f, tMax: f32) -> Hit {
  var r = Ray(ro, d, safeInv(d));
  var h = Hit(tMax, 0.0, 0.0, NONE, NONE);
  // Dentro de una copia, `base` es lo que había en la pila al entrar
  var copy = NONE;
  var base = 0u;
  var sp = 0u;
  var cur = S.root;
  loop {
    if ((cur & LEAF) == 0u) {
      let n0 = nodes[cur * 4u];
      let n1 = nodes[cur * 4u + 1u];
      let n2 = nodes[cur * 4u + 2u];
      let n3 = nodes[cur * 4u + 3u];
      var b0 = n0.xyz;
      var b1 = n1.xyz;
      var b2 = n2.xyz;
      var b3 = n3.xyz;
      if (MOTION) {
        // Algo se mueve ahí dentro: cada caja va de la de abrir a la de cerrar
        let k = bitcast<u32>(n2.w);
        if (k != 0u) {
          b0 += TIME * (nodes[k].xyz - b0);
          b1 += TIME * (nodes[k + 1u].xyz - b1);
          b2 += TIME * (nodes[k + 2u].xyz - b2);
          b3 += TIME * (nodes[k + 3u].xyz - b3);
        }
      }
      let la = (b0 - r.o) * r.inv;
      let lb = (b1 - r.o) * r.inv;
      let ra = (b2 - r.o) * r.inv;
      let rb = (b3 - r.o) * r.inv;
      let ln = min(la, lb);
      let lx = max(la, lb);
      let rn = min(ra, rb);
      let rx = max(ra, rb);
      let l0 = max(max(ln.x, ln.y), max(ln.z, 0.0));
      let l1 = min(min(lx.x, lx.y), lx.z) * 1.0000005;
      let r0 = max(max(rn.x, rn.y), max(rn.z, 0.0));
      let r1 = min(min(rx.x, rx.y), rx.z) * 1.0000005;
      let hl = l0 <= l1 && l0 < h.t;
      let hr = r0 <= r1 && r0 < h.t;
      let left = bitcast<u32>(n0.w);
      let right = bitcast<u32>(n1.w);
      if (hl && hr) {
        let near = r0 < l0;
        stack[min(sp, STACK_SIZE - 1u)] = select(right, left, near);
        sp++;
        cur = select(left, right, near);
        continue;
      }
      if (hl) { cur = left; continue; }
      if (hr) { cur = right; continue; }
    } else {
      let first = (cur & 0x7fffffffu) >> 3u;
      let count = cur & 7u;
      if (count == 0u) {
        copy = first;
        base = sp;
        let at = S.copies + first * COPY_SIZE;
        r = intoCopy(at, ro, d);
        cur = bitcast<u32>(nodes[at + 3u].w);
        continue;
      }
      for (var i = first; i < first + count; i++) {
        let q = hitTri(i, r.o, r.d, 0.0, h.t);
        if (q.x > 0.0 && !(PICKY && unseen(i, copy))) { h = Hit(q.x, q.y, q.z, i, copy); }
      }
    }
    if (sp == base) {
      if (copy == NONE) { break; }
      // Se acabó la copia: de vuelta al mundo
      copy = NONE;
      base = 0u;
      r = Ray(ro, d, safeInv(d));
      if (sp == 0u) { break; }
    }
    sp--;
    cur = stack[min(sp, STACK_SIZE - 1u)];
  }
  return h;
}

/// Luz (por color) que llega entre dos puntos: 0 = tapado. Lo que no es opaco deja pasar su parte: los huecos de la
/// opacidad, el tinte de los vidrios y lo que absorben por dentro (camino = salidas − entradas). El orden no importa.
/// `solid`: el vidrio macizo tapa (con cáusticas, si a esa luz se puede llegar por el camino). `within`: el objeto (+ 1) de vidrio en el que
/// está metido el punto; al salir de él, lo que llega muy de lado rebota entero hacia dentro
fn visibility(ro: vec3f, d: vec3f, tMax: f32, solid: bool, within: u32) -> vec3f {
  var r = Ray(ro, d, safeInv(d));
  var copy = NONE;
  var base = 0u;
  var veil = Veil(vec3f(1.0), vec3f(0.0));
  var sp = 0u;
  var cur = S.root;
  loop {
    if ((cur & LEAF) == 0u) {
      let n0 = nodes[cur * 4u];
      let n1 = nodes[cur * 4u + 1u];
      let n2 = nodes[cur * 4u + 2u];
      let n3 = nodes[cur * 4u + 3u];
      var b0 = n0.xyz;
      var b1 = n1.xyz;
      var b2 = n2.xyz;
      var b3 = n3.xyz;
      if (MOTION) {
        // Algo se mueve ahí dentro: cada caja va de la de abrir a la de cerrar
        let k = bitcast<u32>(n2.w);
        if (k != 0u) {
          b0 += TIME * (nodes[k].xyz - b0);
          b1 += TIME * (nodes[k + 1u].xyz - b1);
          b2 += TIME * (nodes[k + 2u].xyz - b2);
          b3 += TIME * (nodes[k + 3u].xyz - b3);
        }
      }
      let la = (b0 - r.o) * r.inv;
      let lb = (b1 - r.o) * r.inv;
      let ra = (b2 - r.o) * r.inv;
      let rb = (b3 - r.o) * r.inv;
      let ln = min(la, lb);
      let lx = max(la, lb);
      let rn = min(ra, rb);
      let rx = max(ra, rb);
      let l0 = max(max(ln.x, ln.y), max(ln.z, 0.0));
      let l1 = min(min(lx.x, lx.y), lx.z) * 1.0000005;
      let r0 = max(max(rn.x, rn.y), max(rn.z, 0.0));
      let r1 = min(min(rx.x, rx.y), rx.z) * 1.0000005;
      let hl = l0 <= l1 && l0 < tMax;
      let hr = r0 <= r1 && r0 < tMax;
      let left = bitcast<u32>(n0.w);
      let right = bitcast<u32>(n1.w);
      if (hl && hr) {
        stack[min(sp, STACK_SIZE - 1u)] = right;
        sp++;
        cur = left;
        continue;
      }
      if (hl) { cur = left; continue; }
      if (hr) { cur = right; continue; }
    } else {
      let first = (cur & 0x7fffffffu) >> 3u;
      let count = cur & 7u;
      if (count == 0u) {
        copy = first;
        base = sp;
        let at = S.copies + first * COPY_SIZE;
        r = intoCopy(at, ro, d);
        cur = bitcast<u32>(nodes[at + 3u].w);
        continue;
      }
      for (var i = first; i < first + count; i++) {
        let q = hitTri(i, r.o, r.d, 0.0, tMax);
        if (q.x > 0.0) {
          if ((bitcast<u32>(tris[i * 3u].w) >> 24u) == 0u) { return vec3f(0.0); }
          if (pane(&veil, i, copy, d, ro + d * q.x, q, solid, within)) { return vec3f(0.0); }
        }
      }
    }
    if (sp == base) {
      if (copy == NONE) { break; }
      copy = NONE;
      base = 0u;
      r = Ray(ro, d, safeInv(d));
      if (sp == 0u) { break; }
    }
    sp--;
    cur = stack[min(sp, STACK_SIZE - 1u)];
  }
  return veil.through * exp(-max(veil.absorbed, vec3f(0.0)));
}

/// El instante de una muestra del píxel, repartido por igual entre las suyas
fn instantOf(pixel: u32, sample: u32) -> f32 { return sample1D(pixel ^ 0x51633e2du, sample, DIM_PIXEL); }
/// Y el de su cámara: el mismo
fn seatTime(pixel: u32, sample: u32) -> f32 { return TIME; }
