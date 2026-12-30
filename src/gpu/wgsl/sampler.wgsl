// Los mismos números de muestreo que src/render/sampler.ts, bit a bit: Sobol con barajado de Owen en las primeras
// decisiones del camino y un hash en el resto.

const DIM_PIXEL = 0u;
const DIM_LIGHT_PICK = 1u;
const DIM_LIGHT = 2u;
const DIM_BSDF = 3u;
const DIM_BSDF_LOBE = 4u;
const DIM_PER_BOUNCE = 5u;
const DIM_HASH = 23u;

fn hash3(a: u32, b: u32, c: u32) -> u32 {
  var h = (a * 0x9e3779b1u) ^ (b * 0x85ebca6bu) ^ (c * 0xc2b2ae35u);
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}

/// Barajado de Owen (Laine y Karras) sobre un número que ya llega con los bits al revés
fn laineKarras(x0: u32, seed: u32) -> u32 {
  var x = x0 + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return x;
}
/// Segunda dimensión de Sobol con los bits al revés: sustituir x por 1 + x en un polinomio de GF(2)
fn sobol1rev(i: u32) -> u32 {
  var v = i;
  v ^= v >> 16u;
  v ^= (v >> 8u) & 0x00ff00ffu;
  v ^= (v >> 4u) & 0x0f0f0f0fu;
  v ^= (v >> 2u) & 0x33333333u;
  v ^= (v >> 1u) & 0x55555555u;
  return v;
}
fn unit(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }

fn sample2D(pixel: u32, sample: u32, dim: u32) -> vec2f {
  if (dim < DIM_HASH) {
    let seed = hash3(pixel, dim, 0x3c6eu);
    let idx = reverseBits(laineKarras(reverseBits(sample), seed));
    let a = reverseBits(laineKarras(idx, hash3(seed, 1u, 0u)));
    let b = reverseBits(laineKarras(sobol1rev(idx), hash3(seed, 2u, 0u)));
    return vec2f(unit(a), unit(b));
  }
  return vec2f(unit(hash3(pixel, sample, dim * 2u)), unit(hash3(pixel, sample, dim * 2u + 1u)));
}
fn sample1D(pixel: u32, sample: u32, dim: u32) -> f32 {
  if (dim < DIM_HASH) {
    let seed = hash3(pixel ^ 0x5bd1e995u, dim, 0x51edu);
    let idx = reverseBits(laineKarras(reverseBits(sample), seed));
    return unit(reverseBits(laineKarras(idx, hash3(seed, 1u, 0u))));
  }
  return unit(hash3(pixel ^ 0x5bd1e995u, sample, dim));
}
fn sampleOpacity(pixel: u32, sample: u32, layer: u32) -> f32 { return sample1D(pixel ^ 0x71c9u, sample, layer); }
/// Números del paseo de la luz dentro de un sólido
fn sampleWalk(pixel: u32, sample: u32, stepN: u32, k: u32) -> f32 { return unit(hash3(pixel ^ 0x3ad1fu, sample, stepN * 4u + k)); }
