// Lo que se mueve, en claves de glTF. Cada cosa se mira muchas veces por segundo y solo se guardan las claves que hacen falta: entre
// dos seguidas, ir en línea recta (o por el giro más corto) da lo mismo que se ha visto. Lo que salta de golpe, como aparecer en
// otro sitio, no se puede repartir entre dos fotogramas: se busca el instante y lleva una clave a cada lado.

/** Unos números que cambian juntos. `line` y `turn` (un cuaternión) se mezclan entre dos claves; `step` cambia de golpe. */
export type Track = {
  readonly target: { readonly node?: number; readonly path: string; readonly extensions?: object }
  readonly type: "SCALAR" | "VEC3" | "VEC4"
  /** Cuántos números lleva cada clave. */
  readonly size: number
  readonly how: "line" | "turn" | "step"
  /** Lo que se puede desviar sin que se note: en sus unidades, o en radianes si es un giro. */
  readonly tol: number
  /** Lo que vale en el archivo cuando no suena ninguna animación. Si nunca se aparta de ahí, no lleva claves. */
  readonly still: ArrayLike<number>
}
/** De dónde salen, en un instante, los números de unas cuantas, seguidos y en el mismo orden. */
export type Source<T> = { readonly tracks: readonly Track[]; readonly read: (now: T) => ArrayLike<number> }
export type Shot = { readonly track: Track; readonly times: Float32Array<ArrayBuffer>; readonly values: Float32Array<ArrayBuffer> }

/** Entre dos claves de un giro, como mucho 20°: hay programas que mezclan los cuaterniones en línea recta, y en más se nota. */
const WIDEST = 2 * Math.sin((20 * Math.PI) / 720)
/** Lo más que se busca hacia delante una clave que valga por las de en medio, y los saltos que se miran. */
const RUN = 90, LEAPS = 48
/** Los números que se guardan mientras se eligen las claves: en una escena enorme, menos fotogramas por segundo. */
const MOST = 1.2e7, LEAST = 6

/** Lo que hay de unos números a otros: el mayor cambio de uno, o los radianes de un giro (q y −q son el mismo). */
function apart(a: Float64Array, b: Float64Array, at: number, { size, how }: Track): number {
  let d = 0
  if (how !== "turn") {
    for (let i = at; i < at + size; i++) d = Math.max(d, Math.abs(a[i] - b[i]))
    return d
  }
  let same = 0, other = 0
  for (let i = at; i < at + 4; i++) (same += (a[i] - b[i]) ** 2), (other += (a[i] + b[i]) ** 2)
  return 4 * Math.asin(Math.min(1, Math.sqrt(Math.min(same, other)) / 2))
}

/** ¿Se puede ir de la clave `a` a la `b` sin las de en medio? */
function direct(times: readonly number[], v: Float64Array, a: number, b: number, { size, how, tol }: Track): boolean {
  const A = a * size, B = b * size
  if (how === "step") {
    for (let i = a + 1; i <= b; i++) for (let k = 0; k < size; k++) if (v[i * size + k] !== v[A + k]) return false
    return true
  }
  let sin = 0, angle = 0
  if (how === "turn") {
    const chord = Math.hypot(v[A] - v[B], v[A + 1] - v[B + 1], v[A + 2] - v[B + 2], v[A + 3] - v[B + 3])
    if (chord > WIDEST) return false
    angle = 2 * Math.asin(chord / 2)
    sin = Math.sin(angle)
  }
  for (let i = a + 1; i < b; i++) {
    const u = (times[i] - times[a]) / (times[b] - times[a]), ka = sin > 1e-9 ? Math.sin((1 - u) * angle) / sin : 1 - u, kb = sin > 1e-9 ? Math.sin(u * angle) / sin : u
    let off = 0
    for (let k = 0; k < size; k++) {
      const d = Math.abs(v[A + k] * ka + v[B + k] * kb - v[i * size + k])
      if (how === "line" ? d > tol : (off += d * d) * 4 > tol * tol) return false
    }
  }
  return true
}

/** Las claves que hacen falta para todas esas cosas a la vez. La última está siempre: una animación dura lo que dura. */
export function thin(times: readonly number[], list: readonly { readonly track: Track; readonly values: Float64Array }[]): number[] {
  const out = [0], n = times.length
  for (let a = 0; a < n - 1; ) {
    let b = a + 1
    while (b + 1 < n && b + 1 - a <= RUN && list.every((x) => direct(times, x.values, a, b + 1, x.track))) b++
    out.push((a = b))
  }
  return out
}

/** Mira lo que cambia de 0 a `length` segundos y devuelve las claves de cada cosa que se aparta de como está. */
export function shoot<T>(at: (t: number) => T, length: number, fps: number, sources: readonly Source<T>[]): { shots: Shot[]; fps: number } {
  const tracks = sources.flatMap((s) => s.tracks), starts: number[] = []
  let width = 0
  for (const t of tracks) (starts.push(width), (width += t.size))
  if (!width || !(length > 0)) return { shots: [], fps }
  const rate = Math.max(Math.min(fps, LEAST), Math.min(fps, Math.floor(MOST / width / length))), frames = Math.max(2, Math.round(length * rate) + 1)
  const take = (t: number): Float64Array => {
    const now = at(t), row = new Float64Array(width)
    let n = 0
    for (const s of sources) {
      const v = s.read(now)
      row.set(v as ArrayLike<number>, n)
      n += v.length
    }
    return row
  }
  let shot = Array.from({ length: frames }, (_, f) => { const t = (f / (frames - 1)) * length; return { t, row: take(t) } })

  // Un cambio mucho mayor que los de al lado, entre dos fotogramas: o es muy rápido o es un salto. Se parte por la mitad hasta verlo
  const more: typeof shot = []
  for (let f = 0; f + 1 < frames && more.length < 2 * LEAPS; f++) {
    const i = tracks.findIndex((x, k) => {
      const d = apart(shot[f].row, shot[f + 1].row, starts[k], x)
      return d > 40 * x.tol && d > 6 * Math.max(f ? apart(shot[f - 1].row, shot[f].row, starts[k], x) : 0, f + 2 < frames ? apart(shot[f + 1].row, shot[f + 2].row, starts[k], x) : 0)
    })
    if (i < 0) continue
    const far = (a: Float64Array, b: Float64Array): number => apart(a, b, starts[i], tracks[i])
    let lo = shot[f], hi = shot[f + 1]
    // Más juntas que una milésima, Blender toma las dos claves por la misma y el salto se vuelve un paseo
    while (hi.t - lo.t > 2e-3) {
      const t = (lo.t + hi.t) / 2, mid = { t, row: take(t) }
      if (far(lo.row, mid.row) > far(mid.row, hi.row)) hi = mid
      else lo = mid
    }
    if (far(lo.row, hi.row) > 0.5 * far(shot[f].row, shot[f + 1].row)) more.push(...[lo, hi].filter((x) => x !== shot[f] && x !== shot[f + 1]))
  }
  if (more.length) shot = [...shot, ...more].sort((a, b) => a.t - b.t)

  const times = shot.map((x) => x.t), shots: Shot[] = []
  tracks.forEach((track, k) => {
    const { size, how, still, tol } = track, at0 = starts[k], v = new Float64Array(times.length * size), rest = Float64Array.from(still)
    let moved = false
    shot.forEach(({ row }, i) => {
      v.set(row.subarray(at0, at0 + size), i * size)
      if (how === "turn" && i) {
        // Por el mismo lado que la anterior, para que al mezclarlas no dé la vuelta larga
        let dot = 0
        for (let c = 0; c < 4; c++) dot += v[i * 4 + c] * v[i * 4 - 4 + c]
        if (dot < 0) for (let c = 0; c < 4; c++) v[i * 4 + c] = -v[i * 4 + c]
      }
      moved ||= apart(v.subarray(i * size, i * size + size), rest, 0, track) > tol
    })
    if (!moved) return
    const keys = thin(times, [{ track, values: v }])
    shots.push({ track, times: Float32Array.from(keys, (i) => times[i]), values: Float32Array.from({ length: keys.length * size }, (_, i) => v[keys[Math.floor(i / size)] * size + (i % size)]) })
  })
  return { shots, fps: rate }
}
