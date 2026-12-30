// Retocar muchas claves a la vez: dejar las que hacen falta, quitar el temblor de una captura, mover, estirar, dar la vuelta. Son cuentas puras sobre unas
// claves, de un valor suelto o de un esqueleto entero; quién es de quién y cuánto se nota lo mira src/ops/retouch.ts.

import { type Quat, qconj, qmul, qnorm } from "../rig/rig.ts"

/** Unas claves: cada una, su segundo y sus números. `turns`: de qué número a cuál van los que son un giro (de cuatro en cuatro). */
export type Rows = { readonly t: readonly number[]; readonly v: readonly Float64Array[]; readonly turns: readonly number[]; readonly loop: boolean; readonly duration: number }

const same = (a: Float64Array, b: Float64Array, o: number): number => (a[o] * b[o] + a[o + 1] * b[o + 1] + a[o + 2] * b[o + 2] + a[o + 3] * b[o + 3] < 0 ? -1 : 1)
/** La otra punta de un número respecto a una clave: lo que hay antes de la primera es lo de después, del revés. Así, suavizar no mueve los extremos ni frena al llegar a ellos. */
function mirrored(v: Float64Array, end: Float64Array, turns: readonly number[]): Float64Array {
  const out = v.map((x, i) => 2 * end[i] - x)
  for (const o of turns) { const e = [...end.subarray(o, o + 4)] as Quat, q = qmul(e, qmul(qconj([...v.subarray(o, o + 4)] as Quat), e)); out.set(q, o) }
  return out
}

/** ¿Acaba como empieza, o sigue hacia el principio en el hueco que queda? Cada valor por su cuenta, y sin contar lo que tiembla. */
export function closes({ t, v, turns, duration }: Rows): boolean {
  const n = t.length, a = v[0], b = v[n - 1]
  if (t[0] + duration - t[n - 1] > 1.5 * ((t[n - 1] - t[0]) / Math.max(1, n - 1))) return true
  for (let j = 0, r = 0; j < a.length; ) {
    const turn = turns[r] === j, end = turn ? (r++, j + 4) : j + 1, gap = (x: Float64Array, y: Float64Array): number => { const s = turn ? same(x, y, j) : 1; let d = 0; for (let k = j; k < end; k++) d = Math.max(d, Math.abs(x[k] - y[k] * s)); return d }
    const range = v.reduce((m, x) => Math.max(m, gap(a, x)), 0), steps = n < 8 ? [] : v.slice(1).map((x, i) => gap(v[i], x)).sort((p, q) => p - q)
    if (gap(a, b) > Math.max(1e-9, 0.02 * range, 3 * (steps[steps.length >> 1] ?? 0))) return false
    j = end
  }
  return true
}

/**
 * Cada clave, donde pasaría una curva suave por las de alrededor (`sigma`: hasta dónde se mira, en segundos): se va el temblor y se queda el gesto. Se ajusta
 * una parábola a cada rato y no una media, que se comería los picos. Las de los extremos no se mueven; si se repite, se mira también la vuelta de al lado.
 * `on`: cuáles se tocan.
 */
export function smoothed(rows: Rows, sigma: number, on: (t: number) => boolean = () => true, parts?: (i: number) => boolean): Float64Array[] {
  const { t, v, turns, duration } = rows, n = t.length, reach = 3.5 * sigma
  if (n < 3 || !(sigma > 0)) return [...v]
  // Que se repita no quiere decir que acabe como empieza: si salta de una vuelta a la siguiente, juntar las dos puntas estropearía las dos
  const loop = rows.loop && closes(rows)
  const at = (i: number): { t: number; v: Float64Array } | null => {
    if (loop) { const k = ((i % n) + n) % n; return { t: t[k] + Math.floor(i / n) * duration, v: v[k] } }
    if (i >= 0 && i < n) return { t: t[i], v: v[i] }
    const end = i < 0 ? 0 : n - 1, k = 2 * end - i
    return k < 0 || k >= n ? null : { t: 2 * t[end] - t[k], v: mirrored(v[k], v[end], turns) }
  }
  // Lo que representa cada clave: medio hueco a cada lado. Con claves apretadas en un sitio y sueltas en otro, ninguna pesa de más
  const cell = (i: number, own: number): number => { const a = at(i - 1), b = at(i + 1); return (b ? b.t - own : 0) + (a ? own - a.t : 0) }
  return v.map((own, i) => {
    if (!on(t[i]) || (!loop && (i === 0 || i === n - 1))) return own
    const size = own.length, T0 = new Float64Array(size), T1 = new Float64Array(size), T2 = new Float64Array(size), S = [0, 0, 0, 0, 0]
    const add = (k: number): boolean => {
      const x = at(k)
      if (!x) return false
      const d = (x.t - t[i]) / sigma
      if (!(Math.abs(d) <= reach / sigma)) return false
      const w = Math.exp(-0.5 * d * d) * cell(k, x.t), w1 = w * d, w2 = w1 * d
      S[0] += w; S[1] += w1; S[2] += w2; S[3] += w2 * d; S[4] += w2 * d * d
      for (let j = 0, r = 0; j < size; ) {
        const s = turns[r] === j ? same(own, x.v, j) : 1, end = turns[r] === j ? (r++, j + 4) : j + 1
        for (; j < end; j++) { const y = x.v[j] * s; T0[j] += y * w; T1[j] += y * w1; T2[j] += y * w2 }
      }
      return true
    }
    add(i)
    for (let k = i - 1; add(k); k--);
    for (let k = i + 1; add(k); k++);
    // La parábola a + b·d + c·d² que mejor pasa por ellas, en d = 0. Con muy pocas alrededor, la media
    const [s0, s1, s2, s3, s4] = S, A = s2 * s4 - s3 * s3, B = s2 * s3 - s1 * s4, C = s1 * s3 - s2 * s2, det = s0 * A + s1 * B + s2 * C, flat = !(det > 1e-9 * s0 ** 3)
    const out = T0.map((x, j) => (flat ? x / s0 : (x * A + T1[j] * B + T2[j] * C) / det))
    for (const o of turns) out.set(qnorm([...out.subarray(o, o + 4)] as Quat), o)
    return parts ? own.map((x, j) => (parts(j) ? out[j] : x)) : out
  })
}

/**
 * Las claves que sobran sin que se note: las que se quedan, por su número. Se empieza con las de los extremos y se va poniendo la que más falta hace en cada
 * hueco, mirando de verdad cómo queda, hasta que ninguna se aparta más de `most`; y luego se prueba a quitar las que se pusieron pronto y ya sobran.
 * `error(quedan, de, a, sale, fino)`: apunta en `sale` lo que se aparta cada clave de la `de` a la `a` si solo quedan esas; `fino`, mirando también entre ellas.
 */
export function needed(n: number, most: number, error: (keep: readonly number[], from: number, to: number, out: Float64Array, fine: boolean) => void, first: readonly number[] = []): number[] {
  let keep = [...new Set([0, ...first, n - 1])].sort((a, b) => a - b)
  const off = new Float64Array(n)
  // Primero mirando solo en las claves, que es lo que decide casi todo; y al final, también entre ellas
  let fine = false
  error(keep, 0, n - 1, off, fine)
  for (let round = 0; round < 400 && keep.length < n; round++) {
    const add: number[] = []
    for (let k = 0; k + 1 < keep.length; k++) {
      let worst = -1
      for (let i = keep[k] + 1; i < keep[k + 1]; i++) if (off[i] > most && (worst < 0 || off[i] > off[worst])) worst = i
      if (worst >= 0) add.push(worst)
    }
    if (!add.length) {
      if (fine) break
      error(keep, 0, n - 1, off, (fine = true))
      continue
    }
    keep = [...keep, ...add].sort((a, b) => a - b)
    // Una clave cambia su hueco y los dos de al lado, que pasan por ella a otra velocidad
    const stale = keep.map(() => false)
    for (const i of add) { const k = keep.indexOf(i); for (let j = k - 2; j <= k + 1; j++) if (j >= 0 && j + 1 < keep.length) stale[j] = true }
    for (let k = 0; k + 1 < keep.length; k++) { if (!stale[k]) continue; let e = k; while (stale[e + 1]) e++; error(keep, keep[k], keep[e + 1], off, fine); k = e }
  }
  const trial = new Float64Array(n)
  for (let i = keep.length - 2; i > 0; i--) {
    if (first.includes(keep[i])) continue
    const less = [...keep.slice(0, i), ...keep.slice(i + 1)], from = less[Math.max(0, i - 3)], to = less[Math.min(less.length - 1, i + 2)]
    // Casi siempre basta con mirar donde estaba para saber que hace falta
    error(less, keep[i], keep[i], trial, false)
    if (trial[keep[i]] > most) continue
    error(less, from, to, trial, true)
    let ok = true
    for (let j = from; ok && j <= to; j++) if (trial[j] > most) ok = false
    if (ok) keep = less
  }
  return keep
}

/** De las que se quedan, las que hacen falta para saber cómo va la curva entre dos claves: las de dentro y dos más a cada lado. */
export function around(keep: readonly number[], from: number, to: number): readonly number[] {
  let a = 0, b = keep.length - 1
  while (a + 3 < keep.length && keep[a + 3] <= from) a++
  while (b - 3 >= 0 && keep[b - 3] >= to) b--
  return a || b < keep.length - 1 ? keep.slice(a, b + 1) : keep
}

/** Los pinchazos de una captura (un dato que se va y vuelve): qué claves lo son. Se miran contra la mediana de las de alrededor, y contra lo que suele apartarse cada una. */
export function spikes(rows: Rows, far: (a: Float64Array, b: Float64Array) => number, times = 6): number[] {
  const { v } = rows, n = v.length, out: number[] = []
  if (n < 5) return out
  const mid = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1], off = v.map((x, i) => (i && i < n - 1 ? Math.min(far(x, v[i - 1]), far(x, v[i + 1])) - 0.5 * far(v[i - 1], v[i + 1]) : 0)), usual = mid(off.map(Math.abs))
  // Uno solo: se aparta de sus dos vecinas mucho más de lo que ellas se apartan entre sí
  off.forEach((d, i) => { if (d > times * usual + 1e-9 && !out.includes(i - 1)) out.push(i) })
  return out
}
