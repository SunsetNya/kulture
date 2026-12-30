// El fotograma que falta entre dos, para la cámara lenta: no se funde uno con otro (se verían dos copias de lo que corre), sino que se busca cuánto se ha movido
// cada trozo de imagen y se pone a medio camino. Se busca desde el instante que falta, hacia los dos lados a la vez, así que no quedan huecos: de lo grande a lo
// pequeño, en una pirámide de imágenes cada vez a la mitad, probando en cada trozo lo que se han movido los de al lado (3DRS, de Haan, 1993). Al pintarlo, cada
// punto es la media de lo que dicen los cuatro trozos que lo rodean: no se ven las juntas.

/** Lo que mide un trozo, y lo que se mira más allá de él al buscarlo. */
const S = 8, ROUND = 4
/** Y al pintarlo. */
const T = 4

type Plane = { w: number; h: number; y: Uint8Array }
function luma(px: ArrayLike<number>, w: number, h: number, ch: number): Plane {
  const y = new Uint8Array(w * h)
  for (let i = 0, o = 0; i < y.length; i++, o += ch) y[i] = (px[o] * 54 + px[o + 1] * 183 + px[o + 2] * 19) >> 8
  return { w, h, y }
}
function half({ w, h, y }: Plane): Plane {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H)
  for (let j = 0; j < H; j++) for (let i = 0, o = j * W, a = 2 * j * w; i < W; i++, o++, a += 2) out[o] = (y[a] + y[a + 1] + y[a + w] + y[a + w + 1] + 2) >> 2
  return { w: W, h: H, y: out }
}
/** Lo que se diferencian los dos lados si ese trozo se ha movido (vx, vy). */
function apart(A: Plane, B: Plane, x0: number, y0: number, vx: number, vy: number, u: number, most: number): number {
  const { w, h } = A, ax = Math.round(-u * vx), ay = Math.round(-u * vy), bx = ax + Math.round(vx), by = ay + Math.round(vy)
  let sum = 0
  for (let y = y0 - ROUND; y < y0 + S + ROUND; y += 2) {
    const ya = y + ay, yb = y + by, ra = (ya < 0 ? 0 : ya >= h ? h - 1 : ya) * w, rb = (yb < 0 ? 0 : yb >= h ? h - 1 : yb) * w
    for (let x = x0 - ROUND + ((y >> 1) & 1); x < x0 + S + ROUND; x += 2) {
      const xa = x + ax, xb = x + bx, d = A.y[ra + (xa < 0 ? 0 : xa >= w ? w - 1 : xa)] - B.y[rb + (xb < 0 ? 0 : xb >= w ? w - 1 : xb)]
      sum += d < 0 ? -d : d
    }
    if (sum > most) return sum
  }
  return sum
}
type Field = { bw: number; bh: number; x: Float32Array; y: Float32Array }
/** Lo que se mueve cada trozo de una imagen, si se sabe más o menos por la de la mitad. */
function search(A: Plane, B: Plane, u: number, rough: Field | null): Field {
  const bw = Math.ceil(A.w / S), bh = Math.ceil(A.h / S), X = new Float32Array(bw * bh), Y = new Float32Array(bw * bh), cost = new Float32Array(bw * bh)
  // Ir por su cuenta cuesta un poco: donde no hay nada que distinguir, se va con los de al lado
  const stray = (i: number, vx: number, vy: number, bx: number, by: number): number => {
    let sx = 0, sy = 0, n = 0
    for (const [a, b] of AROUND) { const p = bx + a, q = by + b; if (p >= 0 && q >= 0 && p < bw && q < bh) (sx += X[q * bw + p]), (sy += Y[q * bw + p]), n++ }
    return n ? Math.min(60, 3 * (Math.abs(vx - sx / n) + Math.abs(vy - sy / n))) : 0
  }
  if (rough) for (let b = 0; b < bh; b++) for (let a = 0; a < bw; a++) { const k = Math.min(rough.bh - 1, b >> 1) * rough.bw + Math.min(rough.bw - 1, a >> 1); X[b * bw + a] = 2 * rough.x[k]; Y[b * bw + a] = 2 * rough.y[k] }
  const reach = rough ? 1 : 4
  for (let turn = 0; turn < 3; turn++) for (let n = 0; n < bw * bh; n++) {
    const i = turn & 1 ? bw * bh - 1 - n : n, bx = i % bw, by = (i - bx) / bw, x0 = bx * S, y0 = by * S
    let vx = X[i], vy = Y[i], best = apart(A, B, x0, y0, vx, vy, u, Infinity) + stray(i, vx, vy, bx, by)
    const attempt = (a: number, b: number): boolean => { if (a === vx && b === vy) return false; const s = stray(i, a, b, bx, by), c = apart(A, B, x0, y0, a, b, u, best - s) + s; if (c >= best) return false; best = c; vx = a; vy = b; return true }
    for (const [a, b] of AROUND) { const p = bx + a, q = by + b; if (p >= 0 && q >= 0 && p < bw && q < bh) attempt(X[q * bw + p], Y[q * bw + p]) }
    if (!turn) attempt(0, 0)
    // Y alrededor de lo mejor, mientras mejore
    for (let step = 0; step < reach * 4; step++) { const cx = vx, cy = vy; let any = false; for (const [a, b] of AROUND) any = attempt(cx + a, cy + b) || any; if (!any) break }
    X[i] = vx
    Y[i] = vy
    cost[i] = best
  }
  return { bw, bh, x: X, y: Y }
}
const AROUND = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const

/**
 * Los mismos movimientos en trozos de la mitad: cada uno elige entre los de alrededor el que mejor le va, mirando solo lo suyo. Es lo que hace que el canto de algo que
 * se mueve sea su canto, y no lleve pegado un ribete del fondo.
 */
function sharper(A: Plane, B: Plane, u: number, f: Field): Field {
  const { w, h } = A, bw = Math.ceil(w / T), bh = Math.ceil(h / T), X = new Float32Array(bw * bh), Y = new Float32Array(bw * bh), v = 1 - u
  const off = (x0: number, y0: number, vx: number, vy: number, most: number): number => {
    const ax = Math.round(-u * vx), ay = Math.round(-u * vy), bx = Math.round(v * vx), by = Math.round(v * vy)
    let sum = 0
    for (let y = y0 - 1; y <= y0 + T; y++) {
      const ya = y + ay, yb = y + by, ra = (ya < 0 ? 0 : ya >= h ? h - 1 : ya) * w, rb = (yb < 0 ? 0 : yb >= h ? h - 1 : yb) * w
      for (let x = x0 - 1; x <= x0 + T; x++) { const xa = x + ax, xb = x + bx, d = A.y[ra + (xa < 0 ? 0 : xa >= w ? w - 1 : xa)] - B.y[rb + (xb < 0 ? 0 : xb >= w ? w - 1 : xb)]; sum += d < 0 ? -d : d }
      if (sum > most) return sum
    }
    return sum
  }
  for (let q = 0; q < bh; q++) for (let p = 0; p < bw; p++) {
    const cx = Math.min(f.bw - 1, p >> 1), cy = Math.min(f.bh - 1, q >> 1), own = cy * f.bw + cx
    // Lo suyo, y con algo de ventaja: lo que da igual se queda como estaba
    let vx = f.x[own], vy = f.y[own], best = off(p * T, q * T, vx, vy, Infinity) - 12
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const c = cx + a, d = cy + b
      if (c < 0 || d < 0 || c >= f.bw || d >= f.bh) continue
      const x = f.x[d * f.bw + c], y = f.y[d * f.bw + c]
      if (x === vx && y === vy) continue
      const s = off(p * T, q * T, x, y, best)
      if (s < best) (best = s), (vx = x), (vy = y)
    }
    X[q * bw + p] = vx
    Y[q * bw + p] = vy
  }
  return { bw, bh, x: X, y: Y }
}

/** Lo que hay a `u` (0 a 1) del camino de `a` a `b`, que miden lo mismo. */
export function between(a: Uint8Array, b: Uint8Array, w: number, h: number, ch: 3 | 4, u: number): Uint8Array {
  if (u <= 0.002) return a
  if (u >= 0.998) return b
  const A = [luma(a, w, h, ch)], B = [luma(b, w, h, ch)]
  while (Math.min(A.at(-1)!.w, A.at(-1)!.h) > 40 && A.length < 6) A.push(half(A.at(-1)!)), B.push(half(B.at(-1)!))
  let f: Field | null = null
  for (let k = A.length - 1; k >= 0; k--) f = search(A[k], B[k], u, f)
  const { bw, bh, x: X, y: Y } = (f = sharper(A[0], B[0], u, f!)), out = new Uint8Array(w * h * ch), sum = new Float32Array(T * T * ch), v = 1 - u
  // Por cuadros: los que hay entre los centros de cuatro trozos, que son los que opinan
  const ease = Float32Array.from({ length: T }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / T))
  for (let by = -1; by < bh; by++) for (let bx = -1; bx < bw; bx++) {
    const x0 = bx * T + T / 2, y0 = by * T + T / 2
    if (x0 >= w || y0 >= h) continue
    sum.fill(0)
    let done = 0
    for (let k = 0; k < 4; k++) {
      const p = Math.min(bw - 1, Math.max(0, bx + (k & 1))), q = Math.min(bh - 1, Math.max(0, by + (k >> 1))), i = q * bw + p, vx = X[i], vy = Y[i]
      let share = 1
      // Si dos dicen lo mismo, se cuenta una vez
      let twin = false
      for (let j = 0; j < k; j++) { const m = Math.min(bh - 1, Math.max(0, by + (j >> 1))) * bw + Math.min(bw - 1, Math.max(0, bx + (j & 1))); if (X[m] === vx && Y[m] === vy) twin = true }
      if (twin) continue
      const who = [0, 1, 2, 3].filter((j) => { const m = Math.min(bh - 1, Math.max(0, by + (j >> 1))) * bw + Math.min(bw - 1, Math.max(0, bx + (j & 1))); return X[m] === vx && Y[m] === vy })
      if (who.length === 4) share = 0
      const ax = -u * vx, ay = -u * vy, cx = v * vx, cy = v * vy
      for (let y = Math.max(0, -y0); y < T && y0 + y < h; y++) for (let x = Math.max(0, -x0); x < T && x0 + x < w; x++) {
        let g = 1
        if (share) { g = 0; for (const j of who) g += (j & 1 ? ease[x] : 1 - ease[x]) * (j >> 1 ? ease[y] : 1 - ease[y]) }
        if (g <= 0) continue
        add(a, w, h, ch, x0 + x + ax, y0 + y + ay, g * v, sum, (y * T + x) * ch)
        add(b, w, h, ch, x0 + x + cx, y0 + y + cy, g * u, sum, (y * T + x) * ch)
      }
      done += who.length
      if (done >= 4) break
    }
    for (let y = Math.max(0, -y0); y < T && y0 + y < h; y++) for (let x = Math.max(0, -x0); x < T && x0 + x < w; x++) { const o = ((y0 + y) * w + x0 + x) * ch, i = (y * T + x) * ch; for (let c = 0; c < ch; c++) out[o + c] = sum[i + c] + 0.5 }
  }
  sparks(out, [a, b], [A[0], B[0]], f, w, h, ch, u)
  return out
}
/** Lo que tiene que brillar un punto más que lo de alrededor para que empiece a contar, y para ser el centro de una chispa. */
const FAINT = 4, CLEAR = 45
/** El menor (o el mayor) de los que tiene a los lados, en una dirección. Dos pasadas por ventana: cuesta lo mismo sea ancha o estrecha (van Herk, 1992). */
function erode(y: Uint8Array, w: number, h: number, down: boolean, max: boolean, SMALL: number): Uint8Array {
  const out = new Uint8Array(y.length), n = down ? h : w, m = down ? w : h, step = down ? w : 1, K = 2 * SMALL + 1, pad = n + 2 * SMALL, g = new Uint8Array(pad + K), r = new Uint8Array(pad + K), v = new Uint8Array(pad + K), no = max ? 0 : 255
  const pick = max ? (p: number, q: number): number => (p > q ? p : q) : (p: number, q: number): number => (p < q ? p : q)
  for (let l = 0; l < m; l++) {
    const o = down ? l : l * w
    v.fill(no)
    for (let i = 0; i < n; i++) v[i + SMALL] = y[o + i * step]
    for (let i = 0; i < pad + K; i++) g[i] = i % K ? pick(g[i - 1], v[i]) : v[i]
    for (let i = pad + K - 1; i >= 0; i--) r[i] = i === pad + K - 1 || i % K === K - 1 ? v[i] : pick(r[i + 1], v[i])
    for (let i = 0; i < n; i++) out[o + i * step] = pick(r[i], g[i + K - 1])
  }
  return out
}
/** Una chispa: los puntos de su núcleo, los de su halo, dónde cae su centro, y su color. */
type Spark = { at: number[]; halo: number[]; x: number; y: number; rgb: readonly [number, number, number] }
/** Lo que brilla más que todo lo que lo rodea y no está donde lo habría llevado el movimiento (`u`: cuánto de él ha hecho ya). `shine`: cuánto brilla de más cada punto. */
function sparksIn(px: Uint8Array, p: Plane, was: Uint8Array, f: Field, w: number, h: number, ch: number, u: number): { list: Spark[]; shine: Uint8Array } {
  // Lo que se considera pequeño: un punto de hasta un par de centésimas de la imagen
  const small = Math.max(4, Math.round(Math.max(w, h) / 110)), low = erode(erode(p.y, w, h, false, false, small), w, h, true, false, small), open = erode(erode(low, w, h, false, true, small), w, h, true, true, small), shine = Uint8Array.from(p.y, (v, i) => Math.max(0, v - open[i] - FAINT)), list: Spark[] = [], seen = new Uint8Array(w * h)
  // De la más viva a la menos: así una chispa no se pega al dibujo del fondo que tenga al lado
  const from = new Uint32Array(257)
  // Aislada de verdad: brilla el doble que lo que la rodea. El pliegue claro de una manga blanca, no
  const alone = (i: number): boolean => shine[i] >= CLEAR && p.y[i] > 1.8 * open[i] + 25
  for (let i = 0; i < shine.length; i++) if (alone(i)) from[255 - shine[i] + 1]++
  for (let i = 0; i < 256; i++) from[i + 1] += from[i]
  const order = new Uint32Array(from[256])
  for (let i = 0; i < shine.length; i++) if (alone(i)) order[from[255 - shine[i]]++] = i
  const near = (i: number, f: (n: number) => void): void => { const x = i % w; if (x > 0) f(i - 1); if (x < w - 1) f(i + 1); if (i >= w) f(i - w); if (i < w * (h - 1)) f(i + w) }
  for (const s of order) {
    if (seen[s]) continue
    const at = [s], top = shine[s]
    let sx = 0, sy = 0, r = 0, g = 0, b = 0, all = 0, lost = 0
    seen[s] = 1
    for (let k = 0; k < at.length && at.length < 4000; k++) {
      const i = at[k], x = i % w, y = (i - x) / w, m = shine[i], c = Math.min(f.bh - 1, (y / T) | 0) * f.bw + Math.min(f.bw - 1, (x / T) | 0), X = Math.round(x + u * f.x[c]), Y = Math.round(y + u * f.y[c])
      sx += m * x
      sy += m * y
      r += m * px[i * ch]
      g += m * px[i * ch + 1]
      b += m * px[i * ch + 2]
      all += m
      if (X < 0 || Y < 0 || X >= w || Y >= h || p.y[i] - was[Y * w + X] > 13) lost += m
      near(i, (n) => { if (!seen[n] && shine[n] > 0.3 * top) (seen[n] = 1), at.push(n) })
    }
    if (lost <= 0.4 * all || at.length > 4 * small * small) continue
    // El halo: lo que queda alrededor, unos pocos puntos más allá
    const halo: number[] = []
    let rim = at
    for (let ring = 0; ring < 5 && rim.length; ring++) { const next: number[] = []; for (const i of rim) near(i, (n) => { if (!seen[n] && shine[n] > 0.03 * top) (seen[n] = 1), next.push(n) }); halo.push(...next); rim = next }
    list.push({ at, halo, x: sx / all, y: sy / all, rgb: [r / all, g / all, b / all] })
  }
  return { list, shine }
}
/**
 * Las chispas, la nieve, una gota: tan pequeñas y tan rápidas que ningún trozo de imagen las sigue, y en medio desaparecerían. Se busca cada una entera en el otro
 * fotograma (la más cercana que se le parezca) y se lleva a medio camino; la que no tiene pareja se apaga donde estaba, o se enciende donde va a estar.
 */
function sparks(out: Uint8Array, [a, b]: readonly [Uint8Array, Uint8Array], [A, B]: readonly [Plane, Plane], f: Field, w: number, h: number, ch: number, u: number): void {
  const was = luma(out, w, h, ch).y, P = sparksIn(a, A, was, f, w, h, ch, u), Q = sparksIn(b, B, was, f, w, h, ch, u - 1), far = 0.09 * Math.max(w, h), cell = Math.ceil(far), grid = new Map<number, number[]>(), key = (x: number, y: number): number => Math.floor(y / cell) * 4096 + Math.floor(x / cell)
  if (!P.list.length && !Q.list.length) return
  Q.list.forEach((s, i) => { const k = key(s.x, s.y), l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]) })
  // Todas las parejas posibles, de la mejor a la peor: cada una se queda con la primera que quede libre
  const pairs: [cost: number, p: number, q: number][] = []
  P.list.forEach((s, i) => {
    for (let gy = -1; gy <= 1; gy++) for (let gx = -1; gx <= 1; gx++) for (const j of grid.get(key(s.x + gx * cell, s.y + gy * cell)) ?? []) {
      const t = Q.list[j], d = Math.hypot(t.x - s.x, t.y - s.y), size = Math.abs(Math.log(t.at.length / s.at.length)), tone = Math.hypot(...s.rgb.map((v, c) => v - t.rgb[c])) / 100
      if (d < far && size < 1.1 && tone < 1) pairs.push([d / far + size + tone, i, j])
    }
  })
  pairs.sort((x, y) => x[0] - y[0])
  const goes = new Map<number, Spark>(), comes = new Map<number, Spark>()
  for (const [, i, j] of pairs) if (!goes.has(i) && !comes.has(j)) goes.set(i, Q.list[j]), comes.set(j, P.list[i])
  const put = (px: Uint8Array, shine: Uint8Array, s: Spark, dx: number, dy: number, k: number): void => {
    const mx = Math.round(dx), my = Math.round(dy)
    for (const i of [...s.at, ...s.halo]) {
      const x = (i % w) + mx, y = Math.floor(i / w) + my
      if (x < 0 || y < 0 || x >= w || y >= h) continue
      // Con todo su halo: si solo fuera lo más vivo, quedaría un punto blanco recortado
      const o = (y * w + x) * ch, share = k * Math.min(1, shine[i] / 26)
      for (let c = 0; c < ch; c++) out[o + c] += (px[i * ch + c] - out[o + c]) * share
    }
  }
  // Primero se quita lo que ha dejado a medias la búsqueda donde estaban: ahí va lo que hay en el otro fotograma, sin ellas
  const clear = (other: Uint8Array, shine: Uint8Array, s: Spark, mine: number, rest: number): void => {
    for (const i of [...s.at, ...s.halo]) {
      const x = i % w, y = (i - x) / w, c = Math.min(f.bh - 1, (y / T) | 0) * f.bw + Math.min(f.bw - 1, (x / T) | 0), X = Math.round(x + mine * f.x[c]), Y = Math.round(y + mine * f.y[c]), p = Math.min(w - 1, Math.max(0, Math.round(X + rest * f.x[c]))), q = Math.min(h - 1, Math.max(0, Math.round(Y + rest * f.y[c])))
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue
      const o = (Y * w + X) * ch, share = Math.min(1, shine[i] / 14)
      for (let e = 0; e < ch; e++) out[o + e] += (other[(q * w + p) * ch + e] - out[o + e]) * share
    }
  }
  for (const s of P.list) clear(b, P.shine, s, u, 1 - u)
  for (const s of Q.list) clear(a, Q.shine, s, u - 1, -u)
  P.list.forEach((s, i) => { const t = goes.get(i); put(a, P.shine, s, t ? u * (t.x - s.x) : 0, t ? u * (t.y - s.y) : 0, t ? 1 : 1 - u) })
  Q.list.forEach((s, j) => { const t = comes.get(j); put(b, Q.shine, s, t ? (1 - u) * (t.x - s.x) : 0, t ? (1 - u) * (t.y - s.y) : 0, u) })
}
/** Suma a `out` lo que hay en un punto de la imagen, entre los cuatro de alrededor. */
function add(px: Uint8Array, w: number, h: number, ch: number, x: number, y: number, k: number, out: Float32Array, o: number): void {
  const a = x < 0 ? 0 : x > w - 1 ? w - 1 : x, b = y < 0 ? 0 : y > h - 1 ? h - 1 : y, x0 = a | 0, y0 = b | 0, s = a - x0, t = b - y0, i = (y0 * w + x0) * ch
  if (s < 1e-3 && t < 1e-3) { for (let c = 0; c < ch; c++) out[o + c] += k * px[i + c]; return }
  const r = x0 < w - 1 ? ch : 0, d = y0 < h - 1 ? w * ch : 0, p = k * (1 - s) * (1 - t), q = k * s * (1 - t), m = k * (1 - s) * t, n = k * s * t
  for (let c = 0; c < ch; c++) out[o + c] += p * px[i + c] + q * px[i + r + c] + m * px[i + d + c] + n * px[i + d + r + c]
}
