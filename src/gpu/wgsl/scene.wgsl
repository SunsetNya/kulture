// La escena en la memoria de la GPU. Quien la escribe es src/gpu/encode.ts: si cambia una posición aquí, cambia allí.

const PI = 3.14159265358979;
const FAR = 1e30;
const NONE = 0xffffffffu;

struct Scene {
  eye: vec3f, tanX: f32,
  right: vec3f, tanY: f32,
  up: vec3f, clampL: f32,
  fwd: vec3f, envWeight: f32,
  floorColor: vec3f, floorZ: f32,
  width: u32, height: u32, nLights: u32, flags: u32,
  // Posiciones de cada bloque dentro de `data` (en palabras de 32 bits)
  root: u32, objs: u32, lights: u32, env: u32,
  ggx: u32, perm: u32, seed: u32, pixelAngle: f32,
  lensR: f32, focusD: f32, blades: f32, maxDepth: u32,
  // En qué vector de `nodes` empiezan las copias
  copies: u32,
  // Lo que mide un píxel en ortográfica (con perspectiva crece con la distancia: pixelAngle)
  pixelWidth: f32,
  // Lo que flota en el aire: dónde está y cuántos volúmenes hay (ver haze.wgsl)
  haze: u32, nMedia: u32,
  // Lo que se mueve (ver motion.wgsl): momentos que se guardan, dónde empiezan las posturas (en `nodes`), la cámara y la
  // lista de luces (en `data`; 0 = quietas) y lo que se deforma: desde qué triángulo, cuántos, en cuántos momentos y dónde
  keys: u32, poses: u32, seat: u32, lit: u32,
  bent: u32, nBent: u32, frames: u32, bentAt: u32,
  // Si solo se traza un trozo de la imagen, cuánto se corre su centro (en medias anchuras del trozo)
  shift: vec2f,
  // Cuántas muestras seguidas salen del mismo punto (ver KEEP en path.wgsl)
  split: u32,
  // Lo que brilla sin ser una luz: dónde está su lista en `data` (0 = nada brilla; ver emitters.wgsl)
  glow: u32,
  // Lo que la lente dobla las rectas (core/eye.ts); ceros, nada
  bend: vec2f,
  // En una imagen por partes: hasta dónde mira la oclusión (0 = no se pide), y dónde está en `data`, por objeto, la lista de sus materiales
  aoFar: f32, mats: u32,
  // El ancho de la imagen entera, y por qué píxel suyo empieza el trozo que se traza
  wide: u32, corner: u32,
  // Si cada píxel es un punto de una superficie (TEXEL en src/render/types.ts), dónde empiezan en `data`
  texels: u32, spare: u32,
}
const F_FLOOR = 1u;
/// Números por píxel detrás de la película: las partes de la imagen (PART_STRIDE en src/render/parts.ts) o lo que pone cada grupo de luces
fn apartStride() -> u32 { return select(select(78u, u32(-S.aoFar) * 3u, S.aoFar < 0.0), 0u, S.mats == 0u); }
/// Con desenfoque, el entorno que ve la cámara se guarda en la película (sin él se calcula al revelar)
const F_BACK = 2u;
/// El suelo de sombras es el que se ve en el entorno: floorColor dice por cuánto se multiplica lo que hay ahí
const F_SKY_FLOOR = 8u;
/// Sin perspectiva: los rayos salen paralelos, cada uno de su sitio
const F_ORTHO = 4u;
/// Cáusticas: el vidrio macizo tapa en línea recta, y a la luz se llega por el camino desviado
const F_CAUSTICS = 16u;
/// Es un fotograma de los que se limpian con los de alrededor: detrás de la película se apunta qué ha tocado cada píxel (flow.wgsl)
const F_REEL = 32u;
/// Se apunta la luz que le llega a lo que recoge sombras: el suelo invisible u otra cosa
const F_LIT = 64u;
/// Por un vidrio pulido se ve lo que haya detrás de la imagen: es transparente, o va sobre una foto
const F_SHEER = 128u;
/// El suelo invisible está, pero su sombra va en otra capa: aquí la cámara solo ve un hueco
const F_FLOOR_ELSEWHERE = 256u;
/// En una imagen por partes: se quiere también la luz repartida (difuso, reflejo…), y no solo qué se toca
const F_PARTED = 512u;
/// La cámara mira a todas partes: la imagen es la esfera desenrollada
const F_ROUND = 1024u;
/// No hay cámara: cada píxel mira desde encima a un punto de una superficie, y ese punto cuenta como blanco y mate. Lo que sale es la luz que le llega
const F_TEXELS = 2048u;
/// Hay niebla, humo o fuego. Lo pone src/gpu/tracer.ts al compilar: sin ellos, ese código no llega a la tarjeta
override HAZE: bool = false;
/// Algo se mueve con el obturador abierto. Igual: una escena quieta no lleva nada de ese código
override MOTION: bool = false;
/// Alguna ranura recorta con una foto (hojas, rejas). Solo con estar en el sombreador, y sin llegar a usarse, leer una foto en mitad del recorrido
/// hace las sombras tres veces más lentas
override CUTOUT: bool = false;
/// Algún material lleva fotos. Por lo mismo
override PHOTOS: bool = true;
/// Hay algo que no todos los rayos ven, que solo recoge sombras o que deja un hueco (core/seers.ts). Por lo mismo
override PICKY: bool = false;

/// Lo que pide una orden: qué trozo de la imagen, qué muestras, cuántos puestos hay en la cola y por qué muestra empezó esta imagen
struct Tile { x0: u32, y0: u32, x1: u32, y1: u32, s0: u32, s1: u32, count: u32, first: u32 }

@group(0) @binding(0) var<uniform> S: Scene;
@group(0) @binding(1) var<uniform> T: Tile;
// Nodo interior: 4 vectores = las cajas de sus dos hijos. n0 = mín izq (w = hijo izq), n1 = máx izq (w = hijo der),
// n2 = mín der, n3 = máx der. Un hijo con el bit alto es una hoja: (primer triángulo << 3) | cuántos. Con cero
// triángulos es una copia de una forma repetida: (copia << 3). Las copias van detrás de los nodos (ver bvh.wgsl). Si algo
// se mueve ahí dentro, w de n2 dice en qué vector están esas cuatro cajas al cerrar el obturador.
@group(0) @binding(2) var<storage, read> nodes: array<vec4f>;
// Todo lo demás: objetos, ranuras, capas, instrucciones, tablas, luces y entorno
@group(0) @binding(5) var<storage, read> data: array<u32>;
@group(0) @binding(6) var<storage, read_write> film: array<f32>;

fn F(i: u32) -> f32 { return bitcast<f32>(data[i]); }
fn F3(i: u32) -> vec3f { return vec3f(F(i), F(i + 1u), F(i + 2u)); }

fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn maxc(c: vec3f) -> f32 { return max(c.x, max(c.y, c.z)); }

/// Lente que dobla las rectas (core/eye.ts, `bent` y `unbent`): a dónde va lo que debería caer en `q`, y de dónde viene lo que ha caído en `r`; los dos, en focales
fn bentBy(b: vec2f, q: vec2f) -> vec2f { let s = dot(q, q); return q * (1.0 + s * (b.x + s * b.y)); }
fn unbentBy(b: vec2f, p: vec2f) -> vec2f {
  let r = length(p);
  if ((b.x == 0.0 && b.y == 0.0) || r < 1e-6) { return p; }
  var q = r;
  for (var i = 0; i < 6; i++) { let s = q * q; q -= (q * (1.0 + s * (b.x + s * b.y)) - r) / max(0.05, 1.0 + s * (3.0 * b.x + 5.0 * s * b.y)); }
  return p * (q / r);
}

// Base ortonormal alrededor de un vector unitario: devuelve la tangente; la bitangente es cross(n, t)
fn tangentOf(n: vec3f) -> vec3f {
  if (n.z > -0.99999) {
    let k = 1.0 / (1.0 + n.z);
    return vec3f(1.0 - n.x * n.x * k, -n.x * n.y * k, -n.x);
  }
  return vec3f(0.0, -1.0, 0.0);
}

// Objeto (OBJ_STRIDE palabras): 0 mundo→patrón (3 filas de 4) · 12 normal→patrón (3×3 por filas) · 21 gradiente→mundo
// (3×3 por filas) · 30 D · 31 abierto · 32 ranuras · 33 primer triángulo · 34 reposo (0 = no posado) · 35 tamaño y
// (el 31 son marcas: abierto 1 · líquido 2 · junto 4 · brilla poco 8 · tiene luces suyas 16 · quién no lo ve 32… · recoge sombras 2048 · hueco 4096)
// 36 sitio (3): el reposo va a tamaño unidad, y en el patrón es p · tamaño + sitio · 39 reflejado · 40 lo fino que es (`thin`)
const OBJ_STRIDE = 41u;
fn mulRows4(o: u32, p: vec3f) -> vec3f {
  return vec3f(dot(F3(o), p) + F(o + 3u), dot(F3(o + 4u), p) + F(o + 7u), dot(F3(o + 8u), p) + F(o + 11u));
}
fn mulRows3(o: u32, v: vec3f) -> vec3f { return vec3f(dot(F3(o), v), dot(F3(o + 3u), v), dot(F3(o + 6u), v)); }
