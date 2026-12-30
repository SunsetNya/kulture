// Puntos que se siguen por un vídeo: esquinas bien marcadas (Shi y Tomasi, 1994) y, de un fotograma al siguiente, dónde ha ido a parar el trozo de imagen que las
// rodea (Lucas y Kanade, en una pirámide y con la plantilla fija: Baker y Matthews, 2004). Cada paso se comprueba al revés: si al volver no se cae en el mismo
// sitio, ese punto ya no es el mismo y se deja. Los que se pierden se reponen, y siempre hay por toda la imagen.

/** Un nivel de la pirámide: la luz y hacia dónde cambia. */
type Level = { w: number; h: number; d: Float32Array }
export type Look = readonly Level[]
/** Un punto seguido: en qué fotograma empieza, y dónde está en ese y en cada uno de los siguientes. */
export type Track = { first: number; x: number[]; y: number[] }

const LEVELS = 5, R = 7
/** La pirámide de una imagen en gris (0 a 255). */
export function lookOf(gray: Float32Array, w: number, h: number): Look {
  const out: Level[] = [{ w, h, d: gray }]
  while (out.length < LEVELS && Math.min(out.at(-1)!.w, out.at(-1)!.h) > 40) {
    const { w: W, h: H, d } = out.at(-1)!, a = W >> 1, b = H >> 1, x = new Float32Array(a * H), y = new Float32Array(a * b)
    // Un emborronado de 1-4-6-4-1 antes de quedarse con la mitad: lo fino no baila
    for (let j = 0; j < H; j++) for (let i = 0; i < a; i++) { const o = j * W, c = 2 * i, l = Math.max(0, c - 1), r = Math.min(W - 1, c + 1); x[j * a + i] = (d[o + Math.max(0, c - 2)] + 4 * d[o + l] + 6 * d[o + c] + 4 * d[o + r] + d[o + Math.min(W - 1, c + 2)]) / 16 }
    for (let j = 0; j < b; j++) { const c = 2 * j, r = [Math.max(0, c - 2), Math.max(0, c - 1), c, Math.min(H - 1, c + 1), Math.min(H - 1, c + 2)].map((q) => q * a); for (let i = 0; i < a; i++) y[j * a + i] = (x[r[0] + i] + 4 * x[r[1] + i] + 6 * x[r[2] + i] + 4 * x[r[3] + i] + x[r[4] + i]) / 16 }
    out.push({ w: a, h: b, d: y })
  }
  return out
}

/** Las mejores esquinas que no estén cerca de las que ya hay. `free`: si ese sitio vale (fuera de lo que se ha tapado). */
export function corners(look: Look, most: number, had: readonly (readonly [number, number])[], free: (x: number, y: number) => boolean = () => true): [number, number][] {
  const { w, h, d } = look[0], n = w * h, xx = new Float32Array(n), yy = new Float32Array(n), xy = new Float32Array(n), gap = Math.max(6, Math.round(Math.sqrt((w * h) / most) * 0.6)), M = R + 3
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, a = (d[i + 1] - d[i - 1]) / 2, b = (d[i + w] - d[i - w]) / 2; xx[i] = a * a; yy[i] = b * b; xy[i] = a * b }
  const box = (s: Float32Array): Float32Array => {
    const t = new Float32Array(n), o = new Float32Array(n)
    for (let y = 0; y < h; y++) for (let x = 3, sum = 0; x < w - 3; x++) { if (x === 3) for (let k = 0; k < 7; k++) sum += s[y * w + k]; else sum += s[y * w + x + 3] - s[y * w + x - 4]; t[y * w + x] = sum }
    for (let x = 0; x < w; x++) for (let y = 3, sum = 0; y < h - 3; y++) { if (y === 3) for (let k = 0; k < 7; k++) sum += t[k * w + x]; else sum += t[(y + 3) * w + x] - t[(y - 4) * w + x]; o[y * w + x] = sum }
    return o
  }
  const A = box(xx), B = box(yy), C = box(xy), score = new Float32Array(n)
  let top = 0
  for (let y = M; y < h - M; y++) for (let x = M; x < w - M; x++) { const i = y * w + x, s = (A[i] + B[i]) / 2 - Math.sqrt(((A[i] - B[i]) / 2) ** 2 + C[i] * C[i]); score[i] = s; if (s > top) top = s }
  const list: number[] = [], least = Math.max(60, 0.004 * top)
  for (let y = M; y < h - M; y++) for (let x = M; x < w - M; x++) { const i = y * w + x, s = score[i]; if (s > least && s >= score[i - 1] && s > score[i + 1] && s >= score[i - w] && s > score[i + w]) list.push(i) }
  list.sort((a, b) => score[b] - score[a])
  // En cada casilla, uno: por toda la imagen, y no amontonados en lo que más contrasta
  const cw = Math.ceil(w / gap), taken = new Map<number, [number, number][]>(), put = (x: number, y: number): void => { const k = Math.floor(y / gap) * cw + Math.floor(x / gap), l = taken.get(k); if (l) l.push([x, y]); else taken.set(k, [[x, y]]) }
  for (const [x, y] of had) put(x, y)
  const out: [number, number][] = []
  for (const i of list) {
    const x = i % w, y = (i - x) / w, cx = Math.floor(x / gap), cy = Math.floor(y / gap)
    if (!free(x, y)) continue
    let near = false
    for (let b = -1; b <= 1 && !near; b++) for (let a = -1; a <= 1 && !near; a++) for (const [p, q] of taken.get((cy + b) * cw + cx + a) ?? []) if ((p - x) ** 2 + (q - y) ** 2 < gap * gap) near = true
    if (near) continue
    put(x, y)
    out.push([x, y])
    if (out.length + had.length >= most) break
  }
  return out
}

const SIDE = 2 * R + 1, N = SIDE * SIDE, T = new Float64Array(N), GX = new Float64Array(N), GY = new Float64Array(N)
/** Dónde está en `b` lo que en `a` está en (x, y). `guess`: dónde se espera. null: no se sabe. */
export function follow(a: Look, b: Look, x: number, y: number, guess: readonly [number, number] = [x, y]): [number, number] | null {
  const top = Math.min(a.length, b.length) - 1
  let dx = (guess[0] - x) / 2 ** top, dy = (guess[1] - y) / 2 ** top, off = 0
  for (let l = top; l >= 0; l--) {
    const { w, h, d } = a[l], q = b[l].d, k = 1 / 2 ** l, px = (x + 0.5) * k - 0.5, py = (y + 0.5) * k - 0.5
    if (l < top) (dx *= 2), (dy *= 2)
    if (px < R + 1 || py < R + 1 || px > w - R - 3 || py > h - R - 3) { if (l) continue; return null }
    const x0 = Math.floor(px), y0 = Math.floor(py), u = px - x0, v = py - y0, m = (1 - u) * (1 - v), n = u * (1 - v), o = (1 - u) * v, p = u * v
    let hxx = 0, hxy = 0, hyy = 0, mean = 0, gx0 = 0, gy0 = 0
    for (let j = -R, c = 0; j <= R; j++) for (let i = -R; i <= R; i++, c++) {
      const e = (y0 + j) * w + x0 + i, at = (z: number): number => m * d[z] + n * d[z + 1] + o * d[z + w] + p * d[z + w + 1]
      mean += T[c] = at(e)
      gx0 += GX[c] = (at(e + 1) - at(e - 1)) / 2
      gy0 += GY[c] = (at(e + w) - at(e - w)) / 2
    }
    mean /= N
    gx0 /= N
    gy0 /= N
    let tx = 0, ty = 0, tt = 0
    for (let c = 0; c < N; c++) { const t = (T[c] -= mean), gx = (GX[c] -= gx0), gy = (GY[c] -= gy0); hxx += gx * gx; hxy += gx * gy; hyy += gy * gy; tx += gx * t; ty += gy * t; tt += t * t }
    const det = hxx * hyy - hxy * hxy
    if (det < 1e-3 * N) { if (l) continue; return null }
    for (let turn = 0; turn < 20; turn++) {
      const sx = px + dx, sy = py + dy
      if (!(sx > R + 1 && sy > R + 1 && sx < w - R - 2 && sy < h - R - 2)) { if (l) break; return null }
      const X = Math.floor(sx), Y = Math.floor(sy), s = sx - X, t = sy - Y, m1 = (1 - s) * (1 - t), n1 = s * (1 - t), o1 = (1 - s) * t, p1 = s * t
      let bx = 0, by = 0, sum = 0, all = 0, same = 0
      for (let j = -R, c = 0; j <= R; j++) for (let i = -R; i <= R; i++, c++) { const z = (Y + j) * w + X + i, g = m1 * q[z] + n1 * q[z + 1] + o1 * q[z + w] + p1 * q[z + w + 1]; sum += g; all += g * g; same += T[c] * g; bx += GX[c] * g; by += GY[c] * g }
      // Sin la media y con el mismo contraste: si la cámara cambia de exposición de un fotograma a otro, da igual
      const gain = Math.max(0.5, Math.min(2, same / Math.max(1e-6, all - (sum * sum) / N)))
      bx = tx - gain * bx
      by = ty - gain * by
      off = Math.sqrt(Math.max(0, tt - 2 * gain * same + gain * gain * (all - (sum * sum) / N)) / N)
      const ux = (hyy * bx - hxy * by) / det, uy = (hxx * by - hxy * bx) / det
      dx += ux
      dy += uy
      if (ux * ux + uy * uy < (l ? 1e-3 : 4e-5)) break
    }
  }
  return off > 18 || !Number.isFinite(dx + dy) ? null : [x + dx, y + dy]
}

/** Sigue puntos por `count` imágenes. `load`: la imagen k, en gris. `free`: si en esa imagen vale ese sitio. */
export function trackAll(count: number, load: (k: number) => { w: number; h: number; gray: Float32Array }, most = 320, free?: (k: number, x: number, y: number) => boolean): { tracks: Track[]; w: number; h: number } {
  const done: Track[] = []
  let live: (Track & { vx: number; vy: number })[] = [], prev: Look | null = null, w = 0, h = 0
  for (let k = 0; k < count; k++) {
    const img = load(k), now = lookOf(img.gray, img.w, img.h)
    w = img.w
    h = img.h
    if (prev) {
      // Hacia dónde va la imagen en general: ayuda a los que acaban de nacer, cuando la cámara gira deprisa
      const fast = live.filter((t) => t.x.length > 1), mid = (f: (t: (typeof live)[number]) => number): number => { const v = fast.map(f).sort((a, b) => a - b); return v[v.length >> 1] ?? 0 }, gx = mid((t) => t.vx), gy = mid((t) => t.vy), next: typeof live = []
      for (const t of live) {
        const x = t.x.at(-1)!, y = t.y.at(-1)!, lone = t.x.length > 1, to = follow(prev, now, x, y, [x + (lone ? t.vx : gx), y + (lone ? t.vy : gy)]) ?? follow(prev, now, x, y), back = to && follow(now, prev, to[0], to[1], [x, y])
        if (!to || !back || (back[0] - x) ** 2 + (back[1] - y) ** 2 > 0.16 || (free && !free(k, to[0], to[1]))) { done.push(t); continue }
        t.vx = to[0] - x
        t.vy = to[1] - y
        t.x.push(to[0])
        t.y.push(to[1])
        next.push(t)
      }
      live = next
    }
    if (live.length < 0.85 * most) for (const [x, y] of corners(now, most, live.map((t) => [t.x.at(-1)!, t.y.at(-1)!] as const), free && ((a, b) => free(k, a, b)))) live.push({ first: k, x: [x], y: [y], vx: 0, vy: 0 })
    prev = now
  }
  return { tracks: [...done, ...live].filter((t) => t.x.length >= 3).map(({ first, x, y }) => ({ first, x, y })), w, h }
}
