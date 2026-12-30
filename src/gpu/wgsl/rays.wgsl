// Los rayos, con las unidades de trazado de la tarjeta: las mismas funciones que bvh.wgsl. Las mallas y el árbol de sus copias los levanta la
// propia tarjeta (src/gpu/rays.ts). Los triángulos opacos de una malla van en una tanda y los demás en otra: por una sombra se pregunta primero a los
// opacos, que basta con dar en uno, y los otros se miran de uno en uno.
//
// Lo que se mueve con el obturador abierto está puesto en el árbol varias veces, una por instante de la tanda, y cada rayo solo ve las del suyo.

@group(0) @binding(16) var tree: acceleration_structure;
/// Por tanda de triángulos de lo que hay en el árbol: dónde empiezan y de qué copia de la escena son. Cada cosa puesta en él dice cuál es la primera suya
@group(0) @binding(18) var<storage, read> parts: array<vec2u>;
/// Algo cambia de sitio o de forma con el obturador abierto: los caminos se reparten entre los instantes de la tanda
override STIRS: bool = false;
/// Los instantes de la tanda (hasta ocho), cuántos son, lo que se aparta de ellos la cámara, que es lo único que puede ir en todos a la vez, y los
/// vértices de lo que se deforma: dónde empiezan los del primer instante y cuántos son por instante. `fan`: cuántos instantes distintos hay para una misma
/// muestra, uno para cada vecino. En las muestras de más de un vídeo (T.x1 = 0): qué parte es esta de cuántas, y a cuántos píxeles de la lista les toca
/// cada ronda, la primera a todos
struct Moments { at: array<vec4f, 2>, count: u32, spread: f32, soft: u32, each: u32, fan: u32, part: u32, parts: u32, pad0: u32, crowds: array<vec4u, 2> }
@group(0) @binding(15) var<uniform> MOMENTS: Moments;
/// En cuál va este camino
var<private> MOMENT: u32 = 0u;
fn rayMask() -> u32 {
  if (PICKY) { return select(EYE, 1u << MOMENT, STIRS); }
  return select(0xffu, 1u << MOMENT, STIRS);
}

fn hitOf(h: RayIntersection) -> Hit {
  let w = parts[h.instance_custom_data + h.geometry_index];
  return Hit(h.t, h.barycentrics.x, h.barycentrics.y, w.x + h.primitive_index, w.y);
}
fn intersect(ro: vec3f, d: vec3f, tMax: f32) -> Hit {
  var rq: ray_query;
  if (PICKY && EYE != 0xffu) {
    // Lo que no todos ven va en las tandas de lo que no es opaco, que se miran de una en una; si solo cuenta lo que recoge sombras, se mira todo
    rayQueryInitialize(&rq, tree, RayDesc(select(RAY_FLAG_NONE, RAY_FLAG_FORCE_NO_OPAQUE, EYE == 64u), rayMask(), 0.0, tMax, ro, d));
    while (rayQueryProceed(&rq)) {
      let c = rayQueryGetCandidateIntersection(&rq);
      let w = parts[c.instance_custom_data + c.geometry_index];
      if (!unseen(w.x + c.primitive_index, w.y)) { rayQueryConfirmIntersection(&rq); }
    }
  } else {
    rayQueryInitialize(&rq, tree, RayDesc(RAY_FLAG_FORCE_OPAQUE, rayMask(), 0.0, tMax, ro, d));
    while (rayQueryProceed(&rq)) {}
  }
  let h = rayQueryGetCommittedIntersection(&rq);
  if (h.kind == RAY_QUERY_INTERSECTION_NONE) { return Hit(tMax, 0.0, 0.0, NONE, NONE); }
  return hitOf(h);
}
fn visibility(ro: vec3f, d: vec3f, tMax: f32, solid: bool, within: u32) -> vec3f {
  var rq: ray_query;
  rayQueryInitialize(&rq, tree, RayDesc(RAY_FLAG_CULL_NO_OPAQUE | RAY_FLAG_TERMINATE_ON_FIRST_HIT, rayMask(), 0.0, tMax, ro, d));
  while (rayQueryProceed(&rq)) {}
  if (rayQueryGetCommittedIntersection(&rq).kind != RAY_QUERY_INTERSECTION_NONE) { return vec3f(0.0); }
  var veil = Veil(vec3f(1.0), vec3f(0.0));
  var gone = false;
  rayQueryInitialize(&rq, tree, RayDesc(RAY_FLAG_CULL_OPAQUE, rayMask(), 0.0, tMax, ro, d));
  while (rayQueryProceed(&rq)) {
    let h = hitOf(rayQueryGetCandidateIntersection(&rq));
    if (h.t > 0.0 && h.t < tMax && pane(&veil, h.tri, h.copy, d, ro + d * h.t, vec3f(h.t, h.u, h.v), solid, within)) {
      gone = true;
      break;
    }
  }
  if (gone) { return vec3f(0.0); }
  return veil.through * exp(-max(veil.absorbed, vec3f(0.0)));
}
/// El instante de una muestra: si solo se mueven la cámara o las luces, cada píxel los reparte a su manera; si no, el que le toca de la tanda
fn instantOf(pixel: u32, sample: u32) -> f32 {
  if (!STIRS) { return sample1D(pixel ^ 0x51633e2du, sample, DIM_PIXEL); }
  let i = pixel - S.seed;
  // Los vecinos de alrededor, a uno distinto cada uno, y de muestra en muestra van rotando
  let mine = (i % S.wide + (i / S.wide) * ((MOMENTS.fan >> 1u) | 1u) + sample) % MOMENTS.fan;
  MOMENT = ((sample - T.s0 / S.split) * MOMENTS.fan + mine) % MOMENTS.count;
  return MOMENTS.at[MOMENT >> 2u][MOMENT & 3u];
}
/// Y el de su cámara. Las cosas están en unos pocos instantes; la cámara, en cualquiera de alrededor: así el barrido no va a saltos
fn seatTime(pixel: u32, sample: u32) -> f32 {
  if (!STIRS) { return TIME; }
  return clamp(TIME + (sample1D(pixel ^ 0x51633e2du, sample, DIM_PIXEL) - 0.5) * MOMENTS.spread, 0.0, 1.0);
}
