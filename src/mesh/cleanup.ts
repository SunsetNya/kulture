// Limpieza de topología: fundir caras que forman una sola superficie plana y quitar vértices que sobran.
// Lo usan las booleanas (que devuelven triángulos) y la operación mesh.dissolve.

import { type Vec3, v3, hypot } from "../math/vec.ts"
import { PolyMesh, MeshBuilder } from "./mesh.ts"
import { type FaceMask } from "./edit.ts"
import { melt, straight } from "./melt.ts"

/**
 * Funde en polígonos las caras vecinas que tengan el mismo número de grupo (los grupos negativos no se tocan).
 * Cada polígono conserva la región y el material de una de sus caras. Nunca crea caras con agujeros.
 */
export function mergeFaces(m: PolyMesh, group: ArrayLike<number>): { mesh: PolyMesh; merged: number; /** De qué cara sale cada una (de un grupo, la primera). */ from?: Int32Array } {
  const r = melt(m.P, m.FO, m.FV, m.nv, group)
  if (!r) return { mesh: m, merged: 0 }
  const { from } = r, soft = m.soft && new Float32Array(r.FV.length * 3)
  // Lo apuntado del redondeo es de cada esquina: la que sigue ahí lo conserva, venga de la cara que venga de las que se han fundido
  if (soft) {
    const kin = new Map<number, number[]>()
    for (let f = 0; f < m.nf; f++) if (group[f] >= 0) { const l = kin.get(group[f]); if (l) l.push(f); else kin.set(group[f], [f]) }
    for (let i = 0; i < from.length; i++) for (const g of (group[from[i]] >= 0 && kin.get(group[from[i]])) || [from[i]]) for (let j = m.FO[g]; j < m.FO[g + 1]; j++) {
      if (!m.soft![j * 3] && !m.soft![j * 3 + 1] && !m.soft![j * 3 + 2]) continue
      for (let k = r.FO[i]; k < r.FO[i + 1]; k++) if (r.FV[k] === m.FV[j]) { for (let c = 0; c < 3; c++) soft[k * 3 + c] = m.soft![j * 3 + c]; break }
    }
  }
  return { mesh: compact(m, r.FO, r.FV, from, soft), merged: m.nf - from.length, from }
}

/** Una malla con las caras `FO`, `FV` (cada una, lo que era la `from`) y solo los vértices que usan. */
function compact(m: PolyMesh, FO: Int32Array, FV: Int32Array, from: Int32Array, soft?: Float32Array): PolyMesh {
  const at = new Int32Array(m.nv).fill(-1), tag = (l: Uint16Array): Uint16Array => new (l.constructor as Uint16ArrayConstructor)(from.length), FR = tag(m.FR), FM = tag(m.FM)
  let n = 0
  for (let k = 0; k < FV.length; k++) at[FV[k]] = 0
  for (let v = 0; v < m.nv; v++) if (at[v] === 0) at[v] = n++
  const P = new Float64Array(n * 3)
  for (let v = 0; v < m.nv; v++) if (at[v] >= 0) for (let c = 0; c < 3; c++) P[at[v] * 3 + c] = m.P[v * 3 + c]
  for (let f = 0; f < from.length; f++) (FR[f] = m.FR[from[f]]), (FM[f] = m.FM[from[f]])
  return new PolyMesh(P, FO, FV.map((v) => at[v]), FR, FM, m.regions, soft)
}

/** Quita los vértices que están en mitad de una arista recta (solo tocan dos aristas y están alineados con ellas). */
export function dissolveCollinear(m: PolyMesh, angle = 0.5): { mesh: PolyMesh; removed: number } {
  const r = straight(m.P, m.FO, m.FV, m.nv, Math.sin((angle * Math.PI) / 180))
  if (!r) return { mesh: m, removed: 0 }
  const FO = new Int32Array(m.nf + 1), FV = new Int32Array(m.FV.length), soft = m.soft && new Float32Array(m.FV.length * 3), from = new Int32Array(m.nf)
  let n = 0
  for (let f = 0; f < m.nf; f++) {
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) if (!r.drop[m.FV[k]]) {
      if (soft) for (let c = 0; c < 3; c++) soft[n * 3 + c] = m.soft![k * 3 + c]
      FV[n++] = m.FV[k]
    }
    from[f] = f
    FO[f + 1] = n
  }
  return { mesh: compact(m, FO, FV.slice(0, n), from, soft?.slice(0, n * 3)), removed: r.count }
}

/**
 * Quita las caras repetidas, con los mismos puntos: de las que miran igual queda una. Las que van espalda con espalda son una lámina de dos caras, y queda
 * una, menos donde son una pared por dentro de algo (a cada lado hay otras dos caras): ahí se van las dos.
 */
export function dropTwins(m: PolyMesh): { mesh: PolyMesh; dropped: number } {
  const { FO, FV, nf } = m, edges = m.edges(), twin = new Int32Array(nf).fill(-1), gone = new Uint8Array(nf)
  let some = 0
  /** 1, los mismos puntos y en el mismo sentido; -1, al revés; 0, otra cara. */
  const alike = (f: number, g: number): number => {
    const a = FO[f], n = FO[f + 1] - a, b = FO[g]
    if (FO[g + 1] - b !== n) return 0
    let at = 0
    while (at < n && FV[b + at] !== FV[a]) at++
    if (at === n) return 0
    const way = FV[b + ((at + 1) % n)] === FV[a + 1] ? 1 : -1
    for (let i = 1; i < n; i++) if (FV[b + ((at + way * i + n) % n)] !== FV[a + i]) return 0
    return way
  }
  // Dos caras iguales comparten todas sus aristas: basta con mirar las que tocan la primera
  for (let f = 0; f < nf; f++) for (const g of edges.get(m.edgeKey(FV[FO[f]], FV[FO[f] + 1]))!) {
    if (g >= f || gone[g] || gone[f]) continue
    const way = alike(f, g)
    if (way > 0) { gone[f] = 1; some++ } else if (way < 0 && twin[g] < 0 && twin[f] < 0) { twin[g] = f; twin[f] = g; some++ }
  }
  if (!some) return { mesh: m, dropped: 0 }
  // Las parejas que siguen unas a otras son la misma pared: se decide por lo que hay en su contorno
  const seen = new Uint8Array(nf)
  for (let s = 0; s < nf; s++) if (twin[s] > s && !seen[s] && !gone[s]) {
    const wall = [s]
    let inner = 0, sheet = 0
    seen[s] = 1
    for (let i = 0; i < wall.length; i++) for (let k = FO[wall[i]]; k < FO[wall[i] + 1]; k++) {
      const u = FV[k], v = FV[k + 1 < FO[wall[i] + 1] ? k + 1 : FO[wall[i]]], around = edges.get(m.edgeKey(u, v))!.filter((f) => !gone[f]), others = around.filter((f) => twin[f] < 0)
      if (others.length > 1) inner++
      else if (others.length || around.length < 3) sheet++
      if (!others.length) for (const f of around) { const g = Math.min(f, twin[f]); if (!seen[g]) { seen[g] = 1; wall.push(g) } }
    }
    for (const f of wall) { gone[twin[f]] = 1; if (inner > sheet) gone[f] = 1 }
  }
  const b = new MeshBuilder()
  b.appendVertices(m)
  for (let f = 0; f < nf; f++) if (!gone[f]) b.copyFace(m, f)
  return { mesh: b.build(), dropped: gone.reduce((n, x) => n + x, 0) }
}

/**
 * Quita las caras sin área sin abrir nada. Una cara así es una línea: por su lado más largo se la salta, y a la vecina de ese lado se le ponen los puntos
 * que tenía en medio.
 */
export function dropSlivers(m: PolyMesh): { mesh: PolyMesh; dropped: number; /** De qué cara sale cada una, si se ha quitado alguna. */ from?: number[] } {
  const least = 1e-12, gone = new Set<number>(), extra = new Map<string, number[]>()
  // Casi nunca hay ninguna: sin montar nada
  let some = false
  for (let f = 0; f < m.nf && !some; f++) some = m.faceArea(f) < least
  if (!some) return { mesh: m, dropped: 0 }
  const edges = m.edges()
  for (let f = 0; f < m.nf; f++) {
    if (m.faceArea(f) >= least) continue
    const v = m.face(f), n = v.length
    let at = 0, long = -1
    for (let i = 0; i < n; i++) { const d = v3.dist(m.vert(v[i]), m.vert(v[(i + 1) % n])); if (d > long) { long = d; at = i } }
    const a = v[at], b = v[(at + 1) % n], mid = Array.from({ length: n - 2 }, (_, i) => v[(at + 2 + i) % n]).reverse(), near = edges.get(m.edgeKey(a, b))!.filter((g) => g !== f)
    // Si por los demás lados no la usa nadie, es un pelo suelto: fuera sin más
    if (v.every((x, i) => i === at || edges.get(m.edgeKey(x, v[(i + 1) % n]))!.length === 1)) { gone.add(f); continue }
    // La vecina recorre ese lado al revés, y no puede ser otra de las que se van
    if (near.length !== 1 || gone.has(near[0]) || m.faceArea(near[0]) < least || mid.some((x) => m.face(near[0]).includes(x))) continue
    gone.add(f)
    extra.set(`${near[0]}:${b},${a}`, [...mid].reverse())
  }
  if (!gone.size) return { mesh: m, dropped: 0 }
  const out = new MeshBuilder(), from: number[] = [], touched = new Set([...extra.keys()].map((k) => +k.split(":")[0]))
  out.appendVertices(m)
  for (let f = 0; f < m.nf; f++) if (!gone.has(f)) { const v = m.face(f); if ((touched.has(f) ? out.face(v.flatMap((a, i) => [a, ...(extra.get(`${f}:${a},${v[(i + 1) % v.length]}`) ?? [])]), m.regionOf(f), m.FM[f]) : out.copyFace(m, f)) >= 0) from.push(f) }
  const mesh = out.build(), was = m.edges().tally, now = mesh.edges().tally
  return now.open > was.open || now.crowded > was.crowded ? { mesh: m, dropped: 0 } : { mesh, dropped: gone.size, from }
}

/** Quita repeticiones y picos (a, b, a) de un contorno y lo parte donde se toque a sí mismo. */
export function cleanLoops(poly: number[]): number[][] {
  const st: number[] = []
  for (const p of poly) {
    if (st.length && st[st.length - 1] === p) continue
    if (st.length >= 2 && st[st.length - 2] === p) {
      st.pop()
      continue
    }
    st.push(p)
  }
  let changed = true
  while (changed && st.length >= 2) {
    changed = false
    if (st[0] === st[st.length - 1]) {
      st.pop()
      changed = true
    } else if (st.length >= 3 && st[1] === st[st.length - 1]) {
      st.shift()
      st.pop()
      changed = true
    } else if (st.length >= 3 && st[0] === st[st.length - 2]) {
      st.pop()
      st.pop()
      changed = true
    }
  }
  const loops: number[][] = []
  const split = (loop: number[]): void => {
    const seenAt = new Map<number, number>()
    for (let i = 0; i < loop.length; i++) {
      const j = seenAt.get(loop[i])
      if (j !== undefined) {
        split(loop.slice(j, i))
        split([...loop.slice(0, j), ...loop.slice(i)])
        return
      }
      seenAt.set(loop[i], i)
    }
    if (loop.length >= 3) loops.push(loop)
  }
  if (st.length >= 3) split(st)
  return loops
}

/**
 * Cierra las aristas que miden menos de `tol`: sus dos puntas pasan a ser una y las caras que se quedan sin anchura
 * desaparecen. No es soldar por cercanía: dos superficies que solo se tocan siguen separadas. Donde cerrarlas dejaría una
 * arista con más de dos caras (un cuello que se estrecha hasta nada), se dejan como están.
 */
export const collapseShort = (m: PolyMesh, tol: number): PolyMesh => collapse(m, tol)?.mesh ?? m

/** Lo mismo, diciendo de qué vértice y de qué cara sale cada uno; null si no hay nada que cerrar. `from`: solo las aristas con una punta de ese vértice en adelante; `only`: solo las de esas caras. */
export function collapse(m: PolyMesh, tol: number, from = 0, only?: Iterable<number>): { mesh: PolyMesh; verts: number[]; faces: number[] } | null {
  const found = new Map<number, [number, number]>(), P = m.P
  for (const f of only ?? Array.from({ length: m.nf }, (_, i) => i)) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
    const a = m.FV[k], b = m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]]
    if ((a >= from || b >= from) && hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) <= tol) found.set(m.edgeKey(a, b), [a, b])
  }
  if (!found.size) return null
  const short = [...found.values()], keep = new Uint8Array(m.nv), near = new Uint8Array(m.nv)
  for (const [a, b] of short) near[a] = near[b] = 1
  /** Las aristas de más de dos caras que hay alrededor de lo que se cierra: lo demás no cambia. */
  const crowded = (mesh: PolyMesh, name: (v: number) => number): number[] => {
    const count = new Map<number, number>()
    for (let f = 0; f < mesh.nf; f++) for (let k = mesh.FO[f]; k < mesh.FO[f + 1]; k++) {
      const a = mesh.FV[k], b = mesh.FV[k + 1 < mesh.FO[f + 1] ? k + 1 : mesh.FO[f]]
      if (near[name(a)] || near[name(b)]) count.set(mesh.edgeKey(a, b), (count.get(mesh.edgeKey(a, b)) ?? 0) + 1)
    }
    return [...count].flatMap(([key, n]) => (n > 2 ? [key] : []))
  }
  const before = crowded(m, (v) => v).length
  for (let round = 0; round < 64; round++) {
    const to = Int32Array.from({ length: m.nv }, (_, i) => i)
    const root = (v: number): number => {
      while (to[v] !== v) v = to[v] = to[to[v]]
      return v
    }
    for (const [a, b] of short) if (!keep[a] && !keep[b]) {
      const x = root(a), y = root(b)
      if (x !== y) to[Math.max(x, y)] = Math.min(x, y)
    }
    const loops: { loop: number[]; f: number }[] = [], back = new Map<string, number>()
    for (let f = 0; f < m.nf; f++) if (!m.face(f).some((v) => near[v])) loops.push({ loop: m.face(f), f })
    else for (const loop of cleanLoops(m.face(f).map(root))) {
      // Dos caras con las mismas puntas en sentido contrario son una lámina sin grosor: se van las dos
      const low = loop.indexOf(Math.min(...loop)), turned = [...loop.slice(low), ...loop.slice(0, low)], key = turned.join(","), other = [turned[0], ...turned.slice(1).reverse()].join(",")
      const twin = back.get(other)
      if (twin !== undefined) {
        loops[twin].loop = []
        back.delete(other)
        continue
      }
      back.set(key, loops.length)
      loops.push({ loop, f })
    }
    const b = new MeshBuilder(), at = new Int32Array(m.nv).fill(-1), names: number[] = [], faces: number[] = []
    for (const { loop, f } of loops) if (loop.length) {
      faces.push(f)
      b.face(loop.map((v) => {
        if (at[v] < 0) {
          at[v] = b.vertex([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
          names.push(v)
        }
        return at[v]
      }), m.regionOf(f), m.FM[f])
    }
    const made = b.build(), worse = crowded(made, (v) => names[v])
    if (worse.length <= before) return { mesh: made, verts: names, faces }
    // Lo que ha juntado de más: esos grupos no se cierran
    const shut = new Set<number>()
    for (const key of worse) for (const v of made.edgeFromKey(key)) shut.add(names[v])
    let more = false
    for (const [a, b2] of short) for (const v of [a, b2]) if (!keep[v] && shut.has(root(v))) {
      keep[v] = 1
      more = true
    }
    if (!more) return null
  }
  return null
}

/**
 * Agrupa caras vecinas que están en el mismo plano y comparten región y material.
 * Devuelve el grupo de cada cara (−1 para las que no entran en la selección).
 */
export function coplanarGroups(m: PolyMesh, mask: FaceMask, angle = 1): Int32Array {
  const group = new Int32Array(m.nf).fill(-1)
  const N = m.faceNormals()
  const cosTol = Math.cos((angle * Math.PI) / 180)
  const box = m.bbox()
  const distTol = Math.max(1e-9, v3.dist(box.min, box.max) * 1e-5)
  // Vecinas por arista
  const adj: number[][] = Array.from({ length: m.nf }, () => [])
  for (const faces of m.edges().values()) {
    if (faces.length !== 2) continue
    adj[faces[0]].push(faces[1])
    adj[faces[1]].push(faces[0])
  }
  let next = 0
  for (let seed = 0; seed < m.nf; seed++) {
    if (!mask[seed] || group[seed] >= 0) continue
    const g = next++
    const n0: Vec3 = [N[seed * 3], N[seed * 3 + 1], N[seed * 3 + 2]]
    const c0 = m.faceCenter(seed)
    group[seed] = g
    const stack = [seed]
    while (stack.length) {
      const f = stack.pop()!
      for (const h of adj[f]) {
        if (!mask[h] || group[h] >= 0 || m.FR[h] !== m.FR[seed] || m.FM[h] !== m.FM[seed]) continue
        if (N[h * 3] * n0[0] + N[h * 3 + 1] * n0[1] + N[h * 3 + 2] * n0[2] < cosTol) continue
        if (Math.abs(v3.dot(v3.sub(m.faceCenter(h), c0), n0)) > distTol) continue
        group[h] = g
        stack.push(h)
      }
    }
  }
  return group
}
