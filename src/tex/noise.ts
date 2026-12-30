// Ruido procedural 3D para las texturas: gradiente tipo Perlin, fbm y celdas (Voronoi).
// Camino caliente: se llama millones de veces por render. Tablas fijas, sin ramas en el gradiente y sin reservar
// memoria. Determinista: mismos argumentos → mismos números en cualquier hilo.

/** Hash entero de 32 bits (mezcla tipo murmur). */
export function hashU32(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35)
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  h ^= h >>> 16
  return h >>> 0
}

// Permutación fija de 0..255 (barajada con un generador congruencial), duplicada para no tener que hacer módulo
export const PERM = new Uint8Array(512)
{
  const p = new Uint8Array(256)
  for (let i = 0; i < 256; i++) p[i] = i
  let s = 0x2545f491
  for (let i = 255; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    const j = s % (i + 1)
    const t = p[i]
    p[i] = p[j]
    p[j] = t
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]
}
// Los 12 gradientes hacia las aristas del cubo (más 4 repetidos para llegar a 16), como en el Perlin mejorado
const GRAD = new Float32Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1,
])

/** Ruido de gradiente en [-1, 1]. La semilla desplaza la rejilla. */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z)
  const X = (fx + seed) & 255, Y = (fy + (seed >>> 8)) & 255, Z = (fz + (seed >>> 16)) & 255
  x -= fx
  y -= fy
  z -= fz
  const u = x * x * x * (x * (x * 6 - 15) + 10)
  const v = y * y * y * (y * (y * 6 - 15) + 10)
  const w = z * z * z * (z * (z * 6 - 15) + 10)
  const A = PERM[X] + Y, B = PERM[X + 1] + Y
  const AA = PERM[A] + Z, AB = PERM[A + 1] + Z, BA = PERM[B] + Z, BB = PERM[B + 1] + Z
  let g = (PERM[AA] & 15) * 3
  const n000 = GRAD[g] * x + GRAD[g + 1] * y + GRAD[g + 2] * z
  g = (PERM[BA] & 15) * 3
  const n100 = GRAD[g] * (x - 1) + GRAD[g + 1] * y + GRAD[g + 2] * z
  g = (PERM[AB] & 15) * 3
  const n010 = GRAD[g] * x + GRAD[g + 1] * (y - 1) + GRAD[g + 2] * z
  g = (PERM[BB] & 15) * 3
  const n110 = GRAD[g] * (x - 1) + GRAD[g + 1] * (y - 1) + GRAD[g + 2] * z
  g = (PERM[AA + 1] & 15) * 3
  const n001 = GRAD[g] * x + GRAD[g + 1] * y + GRAD[g + 2] * (z - 1)
  g = (PERM[BA + 1] & 15) * 3
  const n101 = GRAD[g] * (x - 1) + GRAD[g + 1] * y + GRAD[g + 2] * (z - 1)
  g = (PERM[AB + 1] & 15) * 3
  const n011 = GRAD[g] * x + GRAD[g + 1] * (y - 1) + GRAD[g + 2] * (z - 1)
  g = (PERM[BB + 1] & 15) * 3
  const n111 = GRAD[g] * (x - 1) + GRAD[g + 1] * (y - 1) + GRAD[g + 2] * (z - 1)
  const x00 = n000 + u * (n100 - n000), x10 = n010 + u * (n110 - n010)
  const x01 = n001 + u * (n101 - n001), x11 = n011 + u * (n111 - n011)
  const y0 = x00 + v * (x10 - x00), y1 = x01 + v * (x11 - x01)
  return y0 + w * (y1 - y0)
}

/** Lo que vale de media una cresta: lo que queda de una octava más fina que el píxel. */
const CREST = 0.629
/**
 * Ruido fractal (suma de octavas) en [0, 1], centrado en 0.5. `fine`: cuántas vueltas del dibujo caben en lo que se ve (FK en eval.ts). Una octava más
 * fina que eso no se calcula: vale su media. Calcularla costaba lo mismo que las demás y solo ponía grano que baila. La primera la funde quien llama.
 */
export function fbm(x: number, y: number, z: number, octaves: number, gain: number, lacunarity: number, seed: number, fine = 0): number {
  let sum = 0, amp = 1, norm = 0, k = fine
  for (let o = 0; o < octaves; o++) {
    const w = o ? 1.5 - k : 1
    if (w > 0) sum += (w < 1 ? w : 1) * amp * noise3(x, y, z, seed + o * 131)
    k *= lacunarity
    norm += amp
    amp *= gain
    x *= lacunarity
    y *= lacunarity
    z *= lacunarity
  }
  const v = 0.5 + (0.5 * sum) / norm
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** Suma de crestas en [0, 1]: 1 donde el ruido cruza el cero (líneas finas y continuas), 0 lejos. */
export function ridged(x: number, y: number, z: number, octaves: number, gain: number, lacunarity: number, seed: number, fine = 0): number {
  let sum = 0, amp = 1, norm = 0, k = fine
  for (let o = 0; o < octaves; o++) {
    const w = o ? 1.5 - k : 1
    if (w > 0) {
      const n = noise3(x, y, z, seed + o * 131), r = 1 - (n < 0 ? -n : n)
      sum += amp * (w < 1 ? CREST + (r * r - CREST) * w : r * r)
    } else sum += amp * CREST
    k *= lacunarity
    norm += amp
    amp *= gain
    x *= lacunarity
    y *= lacunarity
    z *= lacunarity
  }
  return sum / norm
}

/**
 * Celdas (Voronoi) sobre una rejilla de lado 1. Escribe en out: [0] distancia al punto más cercano, [1] al
 * segundo, [2] un valor aleatorio 0..1 propio de la celda más cercana. `jitter` 0 = rejilla regular, 1 = libre.
 */
export function cells(x: number, y: number, z: number, jitter: number, seed: number, out: Float64Array): void {
  const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z)
  let f1 = Infinity, f2 = Infinity, id = 0
  for (let k = -1; k <= 1; k++)
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const gx = cx + i, gy = cy + j, gz = cz + k
        const h = hashU32(gx + seed, gy, gz)
        const px = gx + 0.5 + jitter * ((h & 1023) / 1023 - 0.5)
        const py = gy + 0.5 + jitter * (((h >>> 10) & 1023) / 1023 - 0.5)
        const pz = gz + 0.5 + jitter * (((h >>> 20) & 1023) / 1023 - 0.5)
        const dx = px - x, dy = py - y, dz = pz - z
        const d = dx * dx + dy * dy + dz * dz
        if (d < f1) {
          f2 = f1
          f1 = d
          id = h
        } else if (d < f2) f2 = d
      }
  out[0] = Math.sqrt(f1)
  out[1] = Math.sqrt(f2)
  out[2] = (hashU32(id, 0x51ed, seed) >>> 8) / 16777216
}

/** Los puntos de alrededor vistos desde uno, ya en el plano de la superficie: hacia dónde queda cada uno (3 números), su radio y su turno. */
const near = new Float64Array(27 * 5)
/**
 * Puntos redondos y sueltos sobre una rejilla de lado 1: 1 dentro, 0 fuera. Hay uno por celda, a la altura que le toque; se miran de frente a la superficie
 * (la distancia, sin lo que sobresalen de ella), que es lo que los hace redondos y del mismo tamaño en una cara plana, inclinada o curva. Donde dos se
 * montarían, el que va después encoge hasta tocar al otro. `vary`: cuánto más pequeños pueden ser unos que otros; `soft`: qué parte del radio ocupa el borde.
 */
export function roundDots(x: number, y: number, z: number, nx: number, ny: number, nz: number, jitter: number, radius: number, vary: number, soft: number, seed: number): number {
  const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z)
  let n = 0
  for (let k = -1; k <= 1; k++)
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const gx = cx + i, gy = cy + j, gz = cz + k, h = hashU32(gx + seed, gy, gz), turn = (hashU32(h, 0x51ed, seed) >>> 8) / 16777216
        const dx = gx + 0.5 + jitter * ((h & 1023) / 1023 - 0.5) - x, dy = gy + 0.5 + jitter * (((h >>> 10) & 1023) / 1023 - 0.5) - y, dz = gz + 0.5 + jitter * (((h >>> 20) & 1023) / 1023 - 0.5) - z
        // Los de esta capa, y sin que ninguno aparezca de golpe donde la superficie se va alejando de él
        const up = dx * nx + dy * ny + dz * nz, r = radius * (1 - vary * turn) * Math.min(1, (0.6 - Math.abs(up)) * 10)
        if (!(r > 0)) continue
        near[n] = dx - up * nx
        near[n + 1] = dy - up * ny
        near[n + 2] = dz - up * nz
        near[n + 3] = r
        near[n + 4] = turn
        n += 5
      }
  let most = 0
  for (let a = 0; a < n; a += 5) {
    const px = near[a], py = near[a + 1], pz = near[a + 2], d = Math.sqrt(px * px + py * py + pz * pz)
    let r = near[a + 3]
    for (let b = 0; b < n && d < r; b += 5) {
      if (!(near[b + 4] < near[a + 4])) continue
      const ux = near[b] - px, uy = near[b + 1] - py, uz = near[b + 2] - pz
      r = Math.min(r, Math.sqrt(ux * ux + uy * uy + uz * uz) - near[b + 3])
    }
    if (d < r) {
      const t = soft > 0 ? Math.min(1, (r - d) / (r * soft)) : 1
      most = Math.max(most, t * t * (3 - 2 * t))
    }
  }
  return most
}
