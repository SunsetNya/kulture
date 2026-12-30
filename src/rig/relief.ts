// El suelo que sube y baja por donde va alguien: cuestas, bordillos y escaleras. De un camino se guarda a qué altura está el suelo bajo
// cada pie, y de ahí sale todo: por dónde sube el cuerpo (despacio, no a saltos), en qué peldaño se posa cada suela sin pisar el canto,
// cuánto se inclina el pie en una cuesta y cuánto hay que levantarlo para no tropezar. Aquí solo hay cuentas: quien mira la escena es
// quien hace el camino (src/ops/acting.ts), y quien mueve las piernas, src/rig/act.ts.
//
// Las distancias van en metros de camino, vistas desde arriba; las alturas, desde la del sitio del que sale.

/** Un perfil: distancia, altura, distancia, altura… De un punto al siguiente va recto; un canto son dos puntos a la misma distancia. */
export type Line = readonly number[]
/** Lo que pisa quien va por un camino. `left` y `right`: bajo cada pie, a `side` metros del camino. `body`: por dónde sube el cuerpo. `long`: con cuatro patas, lo que hay de las de delante a las de atrás: el cuerpo se inclina con el suelo. */
export type Relief = { readonly side: number; readonly left: Line; readonly right: Line; readonly body: Line; readonly long?: number; /** Trozos del camino, de dónde a dónde, en los que entre un pie y otro hay un escalón y no una cuesta. */ readonly split?: readonly number[] }
export const isRelief = (x: any): x is Relief => !!x && typeof x.side === "number" && x.side >= 0 && (x.long === undefined || (typeof x.long === "number" && x.long > 0)) && (x.split === undefined || (Array.isArray(x.split) && x.split.length % 2 === 0 && x.split.every((v: unknown) => typeof v === "number" && Number.isFinite(v)))) && [x.left, x.right, x.body].every(isLine)
const isLine = (x: unknown): x is Line => Array.isArray(x) && x.length >= 2 && x.length % 2 === 0 && x.every((v) => typeof v === "number" && Number.isFinite(v)) && x.every((v, i) => i % 2 === 1 || i < 2 || v >= x[i - 2])

/** La altura a una distancia. En un canto justo, la de después. */
export function heightAt(line: Line, s: number): number {
  const n = line.length
  if (s < line[0]) return line[1]
  if (s >= line[n - 2]) return line[n - 1]
  let lo = 0, hi = n / 2 - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (line[m * 2] <= s) lo = m
    else hi = m
  }
  const a = line[lo * 2], b = line[hi * 2], u = b > a ? (s - a) / (b - a) : 1
  return line[lo * 2 + 1] + (line[hi * 2 + 1] - line[lo * 2 + 1]) * u
}

/** Lo que tiene que subir o bajar de golpe para ser un canto y no una arruga, en metros de camino. */
const RISER = 0.03
export type Edge = { readonly s: number; readonly up: number }
const known = new WeakMap<Line, readonly Edge[]>()
/** Los cantos de un perfil: dónde están y cuánto suben (o bajan). */
export function edgesOf(line: Line): readonly Edge[] {
  let hit = known.get(line)
  if (!hit) {
    const out: Edge[] = []
    for (let i = 2; i < line.length; i += 2) if (line[i] - line[i - 2] < 1e-6 && Math.abs(line[i + 1] - line[i - 1]) > RISER) out.push({ s: line[i], up: line[i + 1] - line[i - 1] })
    known.set(line, (hit = out))
  }
  return hit
}

/** ¿Es ahí una cuesta o llano, sin ningún canto cerca? */
export const steepAt = (line: Line, s: number): boolean => !edgesOf(line).some((e) => Math.abs(e.s - s) < 0.3)
const splitAt = (split: Relief["split"], s: number): boolean => { for (let i = 0; split && i < split.length; i += 2) if (s >= split[i] && s <= split[i + 1]) return true; return false }
/** Los trozos en los que lo que hay en medio de los dos pies no está a medio camino de lo que pisa cada uno. */
export function splitsOf(middle: Line, left: Line, right: Line, step: number): number[] {
  const out: number[] = [], from = middle[0], to = middle[middle.length - 2]
  for (let s = from; s <= to; s += step) {
    const a = heightAt(left, s), b = heightAt(right, s), off = Math.abs(heightAt(middle, s) - (a + b) / 2)
    if (off < Math.max(0.012, 0.2 * Math.abs(a - b))) continue
    if (out.length && s - out[out.length - 1] < 2.5 * step) out[out.length - 1] = s + step / 2
    else out.push(s - step / 2, s + step / 2)
  }
  return out
}
/** Lo que sube el suelo por cada metro hacia la izquierda en un sitio del camino: una cuesta que se cruza de lado. Entre peldaños, nada. */
export function acrossAt({ left, right, side, split }: Relief, s: number): number {
  if (splitAt(split, s)) return 0
  const rise = side > 0 && steepAt(left, s) && steepAt(right, s) ? (heightAt(left, s) - heightAt(right, s)) / (2 * side) : 0
  return Math.abs(rise) < 0.95 ? rise : 0
}
/** Un perfil a partir de la altura en cada punto: se mira cada `fine`, y donde salta se busca el canto. */
export function lineOf(height: (s: number) => number, from: number, to: number, fine: number): number[] {
  const n = Math.max(1, Math.ceil((to - from) / fine)), out: number[] = []
  let a = from, h = height(from)
  out.push(a, h)
  for (let k = 1; k <= n; k++) {
    const b = from + ((to - from) * k) / n, g = height(b)
    if (Math.abs(g - h) > Math.max(0.6 * RISER, 1.2 * (b - a))) {
      let lo = a, hi = b
      for (let j = 0; j < 12; j++) {
        const m = (lo + hi) / 2, x = height(m)
        if (Math.abs(x - h) <= Math.abs(x - g)) lo = m
        else hi = m
      }
      const s = (lo + hi) / 2
      out.push(s, h, s, g)
    }
    out.push(b, g)
    a = b
    h = g
  }
  return thinned(out, 0.0006)
}
/** Lo mismo con los puntos justos: ninguno de los que sobran se aparta más de `most`. Los cantos se quedan. */
function thinned(line: readonly number[], most: number): number[] {
  const n = line.length / 2, keep = new Uint8Array(n), cut = (i: number): boolean => i > 0 && line[i * 2] - line[i * 2 - 2] < 1e-9
  const split = (a: number, b: number): void => {
    let far = most, at = -1
    for (let i = a + 1; i < b; i++) {
      const span = line[b * 2] - line[a * 2], u = span > 0 ? (line[i * 2] - line[a * 2]) / span : 0, off = Math.abs(line[i * 2 + 1] - line[a * 2 + 1] - (line[b * 2 + 1] - line[a * 2 + 1]) * u)
      if (off > far) (far = off), (at = i)
    }
    if (at < 0) return
    keep[at] = 1
    split(a, at)
    split(at, b)
  }
  let from = 0
  for (let i = 1; i <= n; i++) if (i === n || cut(i)) {
    keep[from] = keep[i - 1] = 1
    split(from, i - 1)
    from = i
  }
  return line.filter((_, i) => keep[i >> 1])
}
/** ¿Es llano? */
export const isFlat = (line: Line, within = 0.004): boolean => line.every((v, i) => i % 2 === 0 || Math.abs(v - line[1]) < within)

/** Un tramo de escalera: del primer canto al último, lo que hay de uno a otro, lo que sube cada uno (o baja) y de cuántos en cuántos se suben. */
export type Flight = { readonly from: number; readonly to: number; readonly run: number; readonly rise: number; readonly count: number; readonly per: number }
/** Los tramos de escalera de un perfil: dos o más cantos seguidos hacia el mismo lado, a la distancia de un peldaño para una pierna de ese largo. Corriendo, o si son pequeños para ella, se suben de varios en varios. */
export function flightsOf(line: Line, leg: number, runs = false): Flight[] {
  const out: Flight[] = [], edges = edgesOf(line)
  for (let i = 0; i < edges.length; ) {
    let k = i
    while (k + 1 < edges.length && Math.sign(edges[k + 1].up) === Math.sign(edges[i].up)) {
      const gap = edges[k + 1].s - edges[k].s, first = edges[i + 1].s - edges[i].s
      if (gap < 0.12 * leg || gap > 0.85 * leg || gap > 1.5 * first || gap < first / 1.5) break
      k++
    }
    const run = (edges[k].s - edges[i].s) / Math.max(1, k - i)
    if (k > i) out.push({ from: edges[i].s, to: edges[k].s, run, per: Math.max(1, Math.round(((runs ? 0.66 : 0.33) * leg) / run)), rise: (heightAt(line, edges[k].s) - heightAt(line, edges[i].s - 1e-6)) / (k - i + 1), count: k - i + 1 })
    i = k + 1
  }
  return out
}

/**
 * Por dónde sube el cuerpo: la altura media de los dos pies, repartida. En una escalera, repartir en lo que mide un peldaño da justo la recta
 * que pasa por el medio de cada uno, a su altura; en lo demás, en un paso. Otra pasada más estrecha redondea donde empieza y acaba.
 * Donde sube o baja va algo agachado, y al bajar más: con la cadera tan alta como en llano, a la pierna que queda más abajo no le llega.
 */
export function bodyLine(left: Line, right: Line, flights: readonly Flight[], length: number, size: number): number[] {
  const from = left[0], to = left[left.length - 2], step = 0.02 * size, n = Math.max(1, Math.ceil((to - from) / step)), h = (to - from) / n
  const window = (s: number): number => flights.find((f) => s > f.from - f.run && s < f.to + f.run)?.run ?? 0.42 * size
  const spread = (z: (s: number) => number, wide: (s: number) => number): number[] => Array.from({ length: n + 1 }, (_, k) => {
    const s = from + k * h, w = wide(s), m = 24
    let sum = 0
    for (let j = 0; j < m; j++) sum += z(s + w * ((j + 0.5) / m - 0.5))
    return sum / m
  })
  const once = spread((s) => (heightAt(left, s) + heightAt(right, s)) / 2, window), flat = once.flatMap((z, k) => [from + k * h, z])
  // Bajando peldaños se deja caer un poco antes de pasar por cada canto, que es cuando pisa el siguiente
  const dip = (s: number): number => { const f = flights.find((f) => f.rise < 0 && s > f.from - f.run && s < f.to + f.run); return f ? 0.02 * Math.cos((2 * Math.PI * (s - f.from)) / f.run + 1.2) * smooth(1 - Math.max(0, f.from - s, s - f.to) / f.run) : 0 }
  const twice = spread((s) => heightAt(flat, s), () => 0.16 * size), way = 0.15 * size, bent = twice.flatMap((_, k) => { const s = from + k * h; const rise = (heightAt(flat, s + way) - heightAt(flat, s - way)) / (2 * way), per = flights.find((f) => s > f.from - f.run && s < f.to + f.run)?.per ?? 1; return [s, size * (rise > 0 ? Math.min(0.04, 0.13 * rise) * (1 + 0.8 * (per - 1)) : Math.min(0.06, -0.2 * rise))] })
  const low = spread((s) => heightAt(bent, s), () => 0.3 * size)
  // Donde sale y donde se para está de pie, sin agachar
  return thinned(twice.flatMap((z, k) => { const s = from + k * h; return [s, z - (low[k] + size * dip(s)) * smooth(s / (0.4 * size)) * smooth((length - s) / (0.4 * size))] }), 0.0008)
}

/** Los trozos en cuesta de un camino, sin contar escaleras: de dónde a dónde y lo más que sube (o baja) por metro. */
export type Slope = { readonly from: number; readonly to: number; readonly rise: number }
export function slopesOf(line: Line, flights: readonly Flight[], length: number, size: number): Slope[] {
  const out: { from: number; to: number; rise: number }[] = [], step = 0.05 * size, half = 0.2 * size
  for (let s = 0; s <= length; s += step) {
    const rise = flights.some((f) => s > f.from - f.run && s < f.to + f.run) ? 0 : (heightAt(line, s + half) - heightAt(line, s - half)) / (2 * half), last = out[out.length - 1]
    if (Math.abs(rise) < 0.08) continue
    if (last && s - last.to < 1.5 * step && Math.sign(rise) === Math.sign(last.rise)) (last.to = s), (last.rise = Math.abs(rise) > Math.abs(last.rise) ? rise : last.rise)
    else out.push({ from: s, to: s, rise })
  }
  return out.filter((x) => x.to - x.from > 0.6 * size)
}

/** Dónde se posa una suela: cuánto se corre por el camino, a qué altura queda el suelo bajo el punto de referencia y cuánto se inclina (subida por metro hacia delante y hacia la izquierda). */
export type Landing = { readonly shift: number; readonly z: number; readonly ahead: number; readonly across: number }
/** Lo que se deja entre la suela y un canto, en partes de lo que mide la suela: con la puntera pegada no se podría levantar el pie. */
const GAP = 0.16
/** Posa en `line` una suela que va de `s + heel` a `s + toe`. `other`: el perfil del otro pie, que queda a `apart` metros hacia la izquierda (o, negativo, hacia la derecha). */
export function landingOn(line: Line, other: Line, apart: number, s: number, heel: number, toe: number): Landing {
  const mid = s + (heel + toe) / 2, edges = edgesOf(line), gap = GAP * (toe - heel)
  let k = 0
  while (k < edges.length && edges[k].s <= mid) k++
  const back = edges[k - 1], front = edges[k], a = back?.s ?? -Infinity, b = front?.s ?? Infinity, long = toe - heel
  // Contra un canto que sube no se puede poner la suela; por uno que baja puede asomar si no cabe entera
  let shift = 0
  if (b - a >= long + 2 * gap) shift = Math.max(a + gap - (s + heel), Math.min(0, b - gap - (s + toe)))
  else if (front && front.up > 0 && !(back && back.up < 0)) shift = b - gap - (s + toe)
  else if (back && back.up < 0 && !(front && front.up > 0)) shift = a + gap / 2 - (s + heel)
  else shift = (a + b) / 2 - mid
  if (!Number.isFinite(shift)) shift = 0
  // El plano que mejor le va a lo que tiene debajo: por el talón y la punta, y subido lo que haga falta para no meterse en un bulto
  const from = Math.max(a + 1e-6, s + shift + heel), to = Math.min(b - 1e-6, s + shift + toe), at = s + shift, z0 = heightAt(line, from), z1 = heightAt(line, to), ahead = to > from ? (z1 - z0) / (to - from) : 0
  let z = z0 + ahead * (at - from), bump = 0
  for (let j = 1; j < 6; j++) { const x = from + ((to - from) * j) / 6; bump = Math.max(bump, heightAt(line, x) - (z0 + ahead * (x - from))) }
  z += bump
  // Hacia los lados, solo en una cuesta: entre dos peldaños no se tuerce el pie
  const near = (l: Line): boolean => edgesOf(l).some((e) => Math.abs(e.s - at) < 2 * long), across = apart && !near(line) && !near(other) ? (heightAt(other, at) - heightAt(line, at)) / apart : 0
  return { shift, z, ahead, across: Math.abs(across) < 0.95 ? across : 0 }
}

const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** De 0 a 1 sin tirones: con `p` mayor que 1 empieza despacio y acaba deprisa; con menos, al revés. */
const eased = (u: number, p: number): number => smooth(p >= 1 ? u ** p : 1 - (1 - u) ** (1 / p))
/** Una joroba que empieza y acaba en 0 sin tirón, más alta antes o después: a la parte `a / (a + b)`. */
const hump = (u: number, a: number, b: number): number => (u <= 0 || u >= 1 ? 0 : (u ** a * (1 - u) ** b) / ((a / (a + b)) ** a * (b / (a + b)) ** b))
const SHAPES: readonly (readonly [number, number])[] = [[2, 2], [2, 3], [3, 2]]
/** Cómo avanza la puntera: 0, como en la animación. Y cómo sube el pie. Al subir una escalera va primero hacia arriba; al bajarla, primero hacia delante. */
const AHEAD: readonly number[] = [0, 1, 1.25, 1.5, 1.8, 2.2, 0.8, 0.65, 0.5], RISE: readonly number[] = [0, 1, 0.8, 0.65, 0.52, 1.25, 1.6, 2]
/** Cómo pasa un pie de una pisada a la siguiente por encima de lo que hay en medio: `go` y `rise`, a qué ritmo avanza y sube (ver `eased`; `rise` 0, acompañando al terreno); `up`, lo que se levanta de más, y cuándo. */
export type Arch = { readonly go: number; readonly rise: number; readonly up: number; readonly a: number; readonly b: number }
const LOW: Arch = { go: 0, rise: 0, up: 0, a: 2, b: 2 }
/** De una pisada a otra, al salir y al llegar: a qué metros están la puntera y el tobillo, y a qué altura el suelo bajo él. `ground`: el terreno sin sus cantos. */
export type Stride = { readonly toe: readonly [number, number]; readonly ankle: readonly [number, number]; readonly z: readonly [number, number]; readonly ground: Line }
/**
 * Un momento del paso: dónde lleva la animación la puntera, cuánto queda el tobillo por delante de ella, y
 * cada punto de la suela respecto a la puntera y al suelo que lleva debajo, que se inclina como el de verdad.
 */
export type Sweep = { readonly u: number; readonly toe: number; readonly ankle: number; readonly points: readonly { readonly s: number; readonly z: number; readonly line: Line }[] }
/** Por dónde va el pie en un momento del paso: la puntera, a qué metros; su suelo, a qué altura bajo el tobillo. */
export function archAt({ go, rise, up, a, b }: Arch, { toe, ankle, z, ground }: Stride, x: Pick<Sweep, "u" | "toe" | "ankle">): { s: number; z: number } {
  const { u } = x, s = go ? toe[0] + (toe[1] - toe[0]) * eased(u, go) : x.toe, off = (k: 0 | 1): number => z[k] - heightAt(ground, ankle[k])
  return { s, z: (rise ? z[0] + (z[1] - z[0]) * eased(u, rise) : heightAt(ground, s + x.ankle) + off(0) + (off(1) - off(0)) * smooth(u)) + (up ? up * hump(u, a, b) : 0) }
}
/** De lo que se deja por debajo, lo que se puede rozar justo al salir y al llegar. */
const ROUGH = 0.1
/**
 * El paso más natural que libra: el que menos se levanta y menos se aparta de la animación. `clear`: lo que se deja por debajo a mitad de camino;
 * `most`: lo más que se levanta. Al salir y al llegar la puntera puede estar contra un canto: ahí solo se roza.
 * Donde el suelo es una cuesta lisa no hace falta arco: de ella se separa en cada momento lo justo (`lift`, en src/rig/act.ts), y arqueando el paso entero corriendo el pie llegaría a la cadera.
 */
export function archOver(sweep: readonly Sweep[], stride: Stride, clear: number, most: number): Arch {
  let best = LOW, price = Infinity
  for (const go of AHEAD) {
    const floor = sweep.map((x) => { const at = archAt({ ...LOW, go }, stride, x).s; return Math.max(...x.points.map((p) => steepAt(p.line, at + p.s) ? -Infinity : Math.max(heightAt(p.line, at + p.s - 0.2 * clear), heightAt(p.line, at + p.s + 0.2 * clear)) - p.z)) + clear * (Math.min(1, 6 * x.u * (1 - x.u)) - ROUGH * Math.max(0, 1 - 6 * Math.min(x.u, 1 - x.u))) })
    // Quedarse atrás estira la pierna y tira de la cadera
    const way = Math.sign(stride.toe[1] - stride.toe[0]), behind = Math.max(0, ...sweep.map((x) => way * (x.toe - archAt({ ...LOW, go }, stride, x).s)))
    for (const rise of RISE) for (const [a, b] of SHAPES) {
      let up = 0
      sweep.forEach((x, k) => { const need = floor[k] - archAt({ ...LOW, go, rise }, stride, x).z; if (need > 0) up = Math.max(up, need / Math.max(0.1, hump(x.u, a, b))) })
      const over = Math.max(0, up - most), p = up + 0.8 * Math.max(0, behind - clear) + clear * ((go ? 0.3 + Math.abs(Math.log(go)) : 0) + (rise ? 0.2 + Math.abs(Math.log(rise)) : 0) + (a === b ? 0 : 0.1)) + 10 * over
      if (p < price - 1e-9) (price = p), (best = { go, rise, up: Math.min(up, most), a, b })
    }
  }
  return best
}
