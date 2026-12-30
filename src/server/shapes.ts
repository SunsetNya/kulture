// Las formas como las quiere la tarjeta gráfica del visor: cada esquina distinta una vez, las normales en ocho bytes, los triángulos ya agrupados por su
// material y las cuentas que three haría al recibirlas (su caja, su esfera, lo gruesas que son) ya hechas. El navegador solo las sube.
//
// Los triángulos van siempre en el mismo orden, por materiales (`cornersInOrder`). Las UV y las pieles hablan de las esquinas de la forma que se ve: donde
// necesitan partir una en dos, o llamarla de otra manera, dicen de cuál sale cada una.
//
// Cada respuesta: cuánto mide la cabecera (cuatro bytes), la cabecera en JSON y las listas, cada una empezando en un múltiplo de cuatro.

import { chordOf } from "../look/clear.ts"
import { type Obj, flexed, midwaysOf, evaluatedMesh, formTriangles, morphsThrough, restMesh, restTriangles, shownTriangles, textureMesh, textureTriangles } from "../core/doc.ts"
import { m4 } from "../math/vec.ts"
import { settledOn } from "../core/morph.ts"
import { normalsLike, trianglesOf } from "../mesh/mesh.ts"
import type { TriBuffers } from "../mesh/triangles.ts"
import { atlasOf } from "../tex/atlas.ts"

const up = (n: number): number => (n + 3) & ~3
/** Una cabecera y sitio para tantos bytes de listas. `take`: la siguiente lista, a cero, para escribirla allí mismo. */
function sheet(header: Record<string, unknown>, bytes: number): { out: Buffer; take: <T extends ArrayBufferView>(Kind: { new (b: ArrayBuffer, at: number, n: number): T; readonly BYTES_PER_ELEMENT: number }, n: number) => T } {
  const text = Buffer.from(JSON.stringify(header)), head = up(text.length), out = Buffer.from(new ArrayBuffer(4 + head + bytes))
  out.writeUInt32LE(head, 0)
  text.copy(out, 4)
  out.fill(0x20, 4 + text.length, 4 + head)
  let at = 4 + head
  return {
    out,
    take(Kind, n) {
      const l = new Kind(out.buffer as ArrayBuffer, at, n)
      at += up(l.byteLength)
      return l
    },
  }
}
/** Una cabecera y sus listas, en un solo trozo. */
function bundled(header: Record<string, unknown>, lists: ArrayBufferView[]): Buffer {
  const { out, take } = sheet(header, lists.reduce((n, l) => n + up(l.byteLength), 0))
  for (const l of lists) take(Uint8Array, l.byteLength).set(new Uint8Array(l.buffer as ArrayBuffer, l.byteOffset, l.byteLength))
  return out
}

type Order = { corner: Uint32Array; /** Qué triángulo es el que va en cada sitio; null si no se mueve ninguno. */ from: Uint32Array | null; groups: [slot: number, start: number, count: number][] }
/** Las esquinas de los triángulos, juntos los de cada ranura de material, y dónde empieza y cuántas lleva cada una. */
function cornersInOrder({ triMaterial: S, corner: C }: TriBuffers): Order {
  const counts: number[] = []
  for (let t = 0; t < S.length; t++) counts[S[t]] = (counts[S[t]] ?? 0) + 1
  const groups: Order["groups"] = [], start: number[] = []
  let at = 0
  counts.forEach((n, s) => {
    groups.push([s, at * 3, n * 3])
    start[s] = at
    at += n
  })
  if (groups.length < 2) return { corner: C, from: null, groups }
  const from = new Uint32Array(S.length), corner = new Uint32Array(C.length)
  for (let t = 0; t < S.length; t++) {
    const to = start[S[t]]++
    from[to] = t
    corner[to * 3] = C[t * 3]
    corner[to * 3 + 1] = C[t * 3 + 1]
    corner[to * 3 + 2] = C[t * 3 + 2]
  }
  return { corner, from, groups }
}
/** Con más esquinas que estas, los índices van en cuatro bytes: en dos, el último número significa otra cosa para WebGL. */
const NARROW = 65_535
const narrow = (l: Uint32Array, n: number): Uint32Array | Uint16Array => (n <= NARROW ? Uint16Array.from(l) : l)

/** Unas normales en ocho bytes cada una. */
function packedNormals(N: Float32Array, out = new Int16Array((N.length / 3) * 4)): Int16Array {
  for (let i = 0, k = 0; i < N.length; i += 3, k += 4) {
    out[k] = Math.round(N[i] * 32767)
    out[k + 1] = Math.round(N[i + 1] * 32767)
    out[k + 2] = Math.round(N[i + 2] * 32767)
  }
  return out
}

/** La forma que se ve de un objeto. */
export function shapeBytes(o: Obj): Buffer {
  const tri = shownTriangles(o), { P, N } = tri, { corner, groups } = cornersInOrder(tri), nu = P.length / 3
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  if (!nu) x0 = y0 = z0 = x1 = y1 = z1 = 0
  const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2]
  let far = 0
  for (let i = 0; i < P.length; i += 3) far = Math.max(far, (P[i] - c[0]) ** 2 + (P[i + 1] - c[1]) ** 2 + (P[i + 2] - c[2]) ** 2)
  return bundled({ corners: nu, wide: nu > NARROW, tris: corner.length / 3, groups, min: [x0, y0, z0], max: [x1, y1, z1], radius: Math.sqrt(far), chord: chordOf(P, corner), edges: restMesh(o).nf <= MOST_EDGES }, [P, packedNormals(N), narrow(corner, nu)])
}
/** Con más caras que estas, sus aristas serían una mancha. */
const MOST_EDGES = 150_000
/** Las aristas de las caras, para dibujar la malla: seis números cada una. */
export function edgeBytes(o: Obj): Buffer {
  const mesh = evaluatedMesh(o)
  if (mesh.nf > MOST_EDGES) return bundled({ edges: 0 }, [])
  const { P, nv } = mesh, all = mesh.edges(), out = new Float32Array(all.size * 6)
  let i = 0
  for (const key of all.keys()) {
    const a = Math.floor(key / nv) * 3, b = (key % nv) * 3
    out[i++] = P[a]
    out[i++] = P[a + 1]
    out[i++] = P[a + 2]
    out[i++] = P[b]
    out[i++] = P[b + 1]
    out[i++] = P[b + 2]
  }
  return bundled({ edges: all.size }, [out])
}

/**
 * Las UV del atlas de un objeto. Donde se corta el desplegado, una misma esquina tiene dos: van las parejas distintas (`from`, de qué esquina de la
 * forma sale cada una) y los triángulos dicho con ellas.
 */
export function uvBytes(o: Obj): Buffer {
  const tri = textureTriangles(o), shown = shownTriangles(o), { uv } = atlasOf(textureMesh(o), tri), { corner, from, groups } = cornersInOrder(shown), nu = shown.vert.length, nc = corner.length
  const first = new Int32Array(nu).fill(-1), next = new Int32Array(nc), of = new Uint32Array(nc), at = new Float32Array(nc * 2), index = new Uint32Array(nc)
  let n = 0
  for (let i = 0; i < nc; i++) {
    const src = ((from ? from[(i / 3) | 0] * 3 + (i % 3) : i) * 2), u = uv[src], v = uv[src + 1], c = corner[i]
    let k = first[c]
    while (k >= 0 && (at[k * 2] !== u || at[k * 2 + 1] !== v)) k = next[k]
    if (k < 0) {
      k = n++
      of[k] = c
      at[k * 2] = u
      at[k * 2 + 1] = v
      next[k] = first[c]
      first[c] = k
    }
    index[i] = k
  }
  return bundled({ corners: n, wide: n > NARROW, tris: nc / 3, groups }, [at.subarray(0, n * 2), of.subarray(0, n), narrow(index, n)])
}

/**
 * La malla en reposo de un objeto vinculado (o con gestos), para que la tarjeta del navegador la doble: de cada esquina distinta de la forma neutra, dónde
 * está, hacia dónde mira, sus cuatro pesos y sus cuatro huesos y, por cada gesto, cuánto se mueve y cuánto gira. Si la forma que se ve lleva un gesto
 * puesto, sus esquinas pueden ser más: `of` dice cuál de las neutras es cada una. null si no tiene ni huesos ni gestos.
 */
export function skinBytes(o: Obj): Buffer | null {
  const through = morphsThrough(o), sk = o.skin && flexed(o), mid = o.skin && o.skin.mode !== "rigid" ? midwaysOf(o)?.mid ?? null : null, steps = mid ? mid.part.length / 4 : 0
  if (!sk && !through) return null
  const forms = through ? Object.entries(through.keys) : [], tri = through ? trianglesOf(through.mesh, o.smooth) : restTriangles(o), shown = shownTriangles(o)
  const { vert, corner, P, N } = tri, n = vert.length, wide = !!sk && ((sk.mats !== undefined && sk.mats.length > 256 * 16) || steps > 0), more = shown.corner === corner ? 0 : shown.vert.length
  // Se escribe todo ya en su sitio: con treinta gestos son decenas de megas, y hacerlos aparte para luego juntarlos era el doble
  const { out, take } = sheet({ corners: n, shown: more, wide, ...(steps ? { steps, bones: o.skin!.full } : {}), rig: sk?.rig ?? null, bind: sk?.bind ?? m4.identity(), morphs: forms.map(([k]) => k) }, n * (12 + 8 + 8 + (wide ? 8 : 4) + 24 * forms.length) + more * 4 + steps * (12 + 8 + 4))
  take(Float32Array, n * 3).set(P)
  packedNormals(N, take(Int16Array, n * 4))
  const weights = take(Uint16Array, n * 4), joints = wide ? take(Uint16Array, n * 4) : take(Uint8Array, n * 4)
  for (let u = 0; u < n; u++) {
    // Sin esqueleto, todo va con un solo hueso que no se mueve
    if (!sk) weights[u * 4] = 65535
    else for (let j = 0; j < 4; j++) {
      joints[u * 4 + j] = sk.idx[vert[u] * 4 + j]
      weights[u * 4 + j] = Math.round(sk.w[vert[u] * 4 + j] * 65535)
    }
  }
  const of = take(Uint32Array, more)
  if (more) for (let c = 0; c < corner.length; c++) of[shown.corner[c]] = corner[c]
  for (const [name, m] of forms) {
    const moved = new Float32Array(through!.mesh.nv * 3), D = take(Float32Array, n * 3), T = take(Float32Array, n * 3)
    m.at.forEach((v, i) => { for (let c = 0; c < 3; c++) moved[v * 3 + c] = m.d[i * 3 + c] })
    for (let u = 0; u < n; u++) for (let c = 0; c < 3; c++) D[u * 3 + c] = moved[vert[u] * 3 + c]
    // Hacia dónde mira con el gesto puesto. Sin modificadores se saca aquí mismo: no hace falta la malla entera con cada uno
    if (o.modifiers.length) {
      const form = formTriangles(o, name)
      if (form) for (let c = 0; c < corner.length; c++) for (let j = 0, a = corner[c] * 3, b = form.corner[c] * 3; j < 3; j++) T[a + j] = form.N[b + j] - N[a + j]
    } else {
      const { mesh, morphs } = o, keys = morphs!.keys, w = settledOn({ keys, on: { [name]: 1 } })[name] ?? 0, Q = mesh!.P.slice()
      m.at.forEach((v, i) => { for (let c = 0; c < 3; c++) Q[v * 3 + c] += w * m.d[i * 3 + c] })
      const bent = normalsLike(mesh!.withPositions(Q), o.smooth, tri)
      for (let i = 0; i < bent.length; i++) T[i] = bent[i] - N[i]
    }
  }
  // Los pasos entre huesos (rig/midway.ts): sus centros, de qué huesos son y sus partes
  if (mid) { take(Float32Array, steps * 3).set(mid.at); take(Uint16Array, steps * 4).set(mid.bone); take(Uint8Array, steps * 4).set(mid.part) }
  return out
}
