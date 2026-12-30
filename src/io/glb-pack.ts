// Lo que se le hace a un glTF ya hecho antes de escribirlo: comprimir sus mallas y animaciones con meshopt, o repartirlo en un .gltf con sus archivos al lado.

import { basename, dirname, join } from "node:path"
import { type Stream, pressed } from "./draco-out.ts"
import { packedTriangles, packedVertices, unpacked } from "./meshopt.ts"
import { writeSafe } from "./safe.ts"

const EXT = "EXT_meshopt_compression", WIDE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
/** Los bytes de una lista de números. */
const bytesOf = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
type Slim = { bytes: Uint8Array; stride: number; componentType: number; type?: string; normalized?: boolean; filter?: string; exact?: boolean }

/** Decimales a pasos de una fracción fija de lo que ocupan: un entero y un exponente común en cada uno, que cambian poco de un vértice al siguiente. */
function stepped(F: Float32Array, wide: number, fine: number): Slim {
  const I = new Int32Array(F.length)
  let span = 0, far = 0
  for (let c = 0; c < wide; c++) { let lo = Infinity, hi = -Infinity; for (let i = c; i < F.length; i += wide) { if (F[i] < lo) lo = F[i]; if (F[i] > hi) hi = F[i] } span = Math.max(span, hi - lo); far = Math.max(far, Math.abs(lo), Math.abs(hi)) }
  const e = Math.max(-100, Math.ceil(Math.max(Math.log2((span || far || 1) / fine), Math.log2((far || 1) / 8388600)))), k = 2 ** -e
  for (let i = 0; i < F.length; i++) I[i] = (e << 24) | (Math.round(F[i] * k) & 0xffffff)
  return { bytes: bytesOf(I), stride: wide * 4, componentType: 5126, filter: "EXPONENTIAL" }
}
/** Direcciones en un octaedro, con doce bits; `wide` 4 si llevan algo más (el lado de una tangente). */
function folded(F: Float32Array, wide: number): Slim {
  const n = F.length / wide, S = new Int16Array(n * 4), top = 2047
  for (let i = 0; i < n; i++) {
    const x = F[i * wide], y = F[i * wide + 1], z = F[i * wide + 2], l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1
    let u = x / l, v = y / l
    if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u >= 0 ? 1 : -1), (1 - Math.abs(u)) * (v >= 0 ? 1 : -1)]
    S[i * 4] = Math.round(u * top)
    S[i * 4 + 1] = Math.round(v * top)
    S[i * 4 + 2] = top
    S[i * 4 + 3] = wide === 4 ? Math.sign(F[i * wide + 3]) * 32767 : 0
  }
  return { bytes: bytesOf(S), stride: 8, componentType: 5122, normalized: true, filter: "OCTAHEDRAL" }
}
/** Giros sin su mayor número, con once bits los otros tres. */
function turned(F: Float32Array): Slim {
  const n = F.length / 4, S = new Int16Array(n * 4), top = 2047
  for (let i = 0; i < n; i++) {
    let big = 0
    for (let c = 1; c < 4; c++) if (Math.abs(F[i * 4 + c]) > Math.abs(F[i * 4 + big])) big = c
    const k = (F[i * 4 + big] < 0 ? -1 : 1) * Math.SQRT2 * top
    for (let c = 1; c < 4; c++) S[i * 4 + c - 1] = Math.round(F[i * 4 + ((big + c) & 3)] * k)
    S[i * 4 + 3] = (top & ~3) | big
  }
  return { bytes: bytesOf(S), stride: 8, componentType: 5122, normalized: true, filter: "QUATERNION" }
}
function shares(F: Float32Array): Slim {
  const U = new Uint16Array(F.length)
  // Que sigan sumando uno: lo que falte, al mayor
  for (let i = 0; i < F.length; i += 4) { let sum = 0, big = i; for (let c = i; c < i + 4; c++) { sum += U[c] = Math.round(F[c] * 65535); if (U[c] > U[big]) big = c } if (sum) U[big] += 65535 - sum }
  return { bytes: bytesOf(U), stride: 8, componentType: 5123, normalized: true }
}

/** Comprime con meshopt lo que pesa de un glTF, sin que se note: menos de una sesentaicincomilésima de cada pieza. */
export function squashed(gltf: any, bin: Buffer): { gltf: any; bin: Buffer } {
  const views: any[] = gltf.bufferViews, how = new Map<number, string>(), one = (i: unknown, what: string): void => { if (typeof i === "number" && !how.has(i)) how.set(i, what) }
  for (const m of gltf.meshes ?? []) for (const p of m.primitives) {
    for (const [k, i] of Object.entries(p.attributes)) one(i, k)
    for (const t of p.targets ?? []) for (const [k, i] of Object.entries(t)) one(i, `~${k}`)
    one(p.indices, "INDEX")
  }
  for (const a of gltf.animations ?? []) for (const c of a.channels) { const s = a.samplers[c.sampler]; one(s.input, "TIME"); one(s.output, c.target.path === "rotation" ? "TURN" : "VALUE") }
  const packs = new Map<number, { bytes: Uint8Array; count: number; stride: number; mode: string; filter?: string }>(), accessors = gltf.accessors.map((a: any, i: number) => {
    const what = how.get(i), v = views[a.bufferView]
    if (!what || !v || a.sparse || a.byteOffset || packs.has(a.bufferView) || a.count < 16) return a
    const wide = WIDE[a.type], raw = bin.subarray(v.byteOffset, v.byteOffset + v.byteLength), copy = Uint8Array.from(raw).buffer
    if (what === "INDEX") {
      if (a.count % 3) return a
      const bytes = packedTriangles(a.componentType === 5125 ? new Uint32Array(copy) : new Uint16Array(copy))
      if (bytes.length < raw.length) packs.set(a.bufferView, { bytes, count: a.count, stride: a.componentType === 5125 ? 4 : 2, mode: "TRIANGLES" })
      return a
    }
    const F = a.componentType === 5126 ? new Float32Array(copy) : null
    let s: Slim | null = null
    if (!F) s = what.startsWith("JOINTS") && !new Uint16Array(copy).some((x) => x > 255) ? { bytes: Uint8Array.from(new Uint16Array(copy)), stride: 4, componentType: 5121 } : v.byteLength / a.count % 4 === 0 ? { bytes: new Uint8Array(copy), stride: v.byteLength / a.count, componentType: a.componentType, ...(a.normalized ? { normalized: true } : {}), exact: true } : null
    else if (what === "NORMAL" || what === "TANGENT") s = folded(F, wide)
    else if (what.startsWith("WEIGHTS")) s = shares(F)
    else if (what.startsWith("TEXCOORD") && F.every((x) => x >= 0 && x <= 1)) s = { bytes: bytesOf(Uint16Array.from(F, (x) => Math.round(x * 65535))), stride: 4, componentType: 5123, normalized: true }
    else if (what === "TURN" && wide === 4) s = turned(F)
    // Los instantes, tal cual: si dos se juntaran, la animación no valdría
    else if (what === "TIME") s = { bytes: new Uint8Array(copy), stride: 4, componentType: 5126, exact: true }
    else if (wide <= 4) s = stepped(F, wide, 65536)
    if (!s) return a
    const bytes = packedVertices(s.bytes, a.count, s.stride)
    if (bytes.length >= raw.length) return a
    packs.set(a.bufferView, { bytes, count: a.count, stride: s.stride, mode: "ATTRIBUTES", ...(s.filter ? { filter: s.filter } : {}) })
    const { min, max, normalized: _n, ...rest } = a, out = { ...rest, componentType: s.componentType, ...(s.normalized ? { normalized: true } : {}) }
    if (!min) return out
    if (s.exact) return { ...out, min, max }
    // Los límites, de lo que se va a leer
    const u = unpacked(bytes, { count: a.count, stride: s.stride, mode: "ATTRIBUTES", filter: s.filter as "NONE" }), G = new Float32Array(u.buffer, u.byteOffset, a.count * wide), lo = new Array(wide).fill(Infinity), hi = new Array(wide).fill(-Infinity)
    for (let k = 0; k < G.length; k++) { const c = k % wide; if (G[k] < lo[c]) lo[c] = G[k]; if (G[k] > hi[c]) hi[c] = G[k] }
    return { ...out, min: lo, max: hi }
  })
  if (!packs.size) return { gltf, bin }
  const parts: Uint8Array[] = []
  let at = 0, spare = 0
  const add = (b: Uint8Array): number => { const from = at, pad = (4 - (b.length % 4)) % 4; parts.push(b, new Uint8Array(pad)); at += b.length + pad; return from }
  const bufferViews = views.map((v, i) => {
    const p = packs.get(i)
    if (!p) return { ...v, byteOffset: add(bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)) }
    const size = p.count * p.stride, from = spare
    spare += size + ((4 - (size % 4)) % 4)
    return { ...v, buffer: 1, byteOffset: from, byteLength: size, ...(p.mode === "ATTRIBUTES" && v.target ? { byteStride: p.stride } : {}), extensions: { [EXT]: { buffer: 0, byteOffset: add(p.bytes), byteLength: p.bytes.length, byteStride: p.stride, count: p.count, mode: p.mode, ...(p.filter ? { filter: p.filter } : {}) } } }
  })
  const small = accessors.some((a: any) => a.componentType === 5122), need = [EXT, ...(small ? ["KHR_mesh_quantization"] : [])]
  return {
    gltf: { ...gltf, accessors, bufferViews, extensionsUsed: [...new Set([...(gltf.extensionsUsed ?? []), ...need])].sort(), extensionsRequired: [...new Set([...(gltf.extensionsRequired ?? []), ...need])].sort(), buffers: [{ byteLength: at }, { byteLength: spare, extensions: { [EXT]: { fallback: true } } }] },
    bin: Buffer.concat(parts),
  }
}

const DRACO = "KHR_draco_mesh_compression"
/**
 * Comprime con Draco las mallas de un glTF: ocupan la mitad que con meshopt, y a cambio tardan más en hacerse y en abrirse. Los vértices cambian de orden, así que
 * lo que se cuenta vértice a vértice por otro lado (los gestos) se queda sin comprimir.
 */
export function dracoed(gltf: any, bin: Buffer): { gltf: any; bin: Buffer } {
  const views: any[] = gltf.bufferViews, accessors: any[] = gltf.accessors.map((a: any) => ({ ...a })), gone = new Set<number>(), kept = new Set<number>(), blobs: Uint8Array[] = [], known = new Map<string, any>()
  const floats = (i: number): ArrayLike<number> => { const a = gltf.accessors[i], v = views[a.bufferView], copy = Uint8Array.from(bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)).buffer; return a.componentType === 5126 ? new Float32Array(copy) : a.componentType === 5125 ? new Uint32Array(copy) : a.componentType === 5123 ? new Uint16Array(copy) : new Uint8Array(copy) }
  const meshes = gltf.meshes.map((m: any) => ({ ...m, primitives: m.primitives.map((p: any) => {
    const parts = Object.entries(p.attributes) as [string, number][], all = [...parts.map(([, i]) => i), p.indices as number], plain = !p.targets && all.every((i) => gltf.accessors[i].bufferView !== undefined && !gltf.accessors[i].sparse), key = all.join()
    if (!plain) { all.forEach((i) => kept.add(i)); return p }
    let made = known.get(key)
    if (made === undefined) {
      const press = pressed(floats(p.indices), parts.map(([name, i]): Stream => {
        const a = gltf.accessors[i], wide = WIDE[a.type]
        return { data: floats(i), wide, kind: name === "POSITION" ? "position" : name === "NORMAL" ? "normal" : name.startsWith("TEXCOORD") ? "uv" : name.startsWith("COLOR") ? "color" : "other", bits: a.componentType !== 5126 ? null : name === "POSITION" ? 16 : name === "NORMAL" ? 10 : name.startsWith("TEXCOORD") ? 14 : 12 }
      }))
      made = press && press.bytes.length < all.reduce((n, i) => n + views[gltf.accessors[i].bufferView].byteLength, 0) ? { view: views.length + blobs.push(press.bytes) - 1, points: press.points, faces: press.faces } : null
      known.set(key, made)
    }
    if (!made) { all.forEach((i) => kept.add(i)); return p }
    for (const i of all) gone.add(i)
    // Quien no sepa abrirlo ve al menos cuántos son y dónde caben
    const twin = (i: number, count: number, more: object = {}): number => { const { bufferView: _v, byteOffset: _o, ...a } = gltf.accessors[i]; return accessors.push({ ...a, count, ...more }) - 1 }
    made.own ??= { attributes: Object.fromEntries(parts.map(([k, i]) => [k, twin(i, made.points)])), indices: twin(p.indices, made.faces * 3, { componentType: made.points > 65_535 ? 5125 : 5123 }) }
    return { ...p, ...made.own, extensions: { ...p.extensions, [DRACO]: { bufferView: made.view, attributes: Object.fromEntries(parts.map(([k], n) => [k, n])) } } }
  }) }))
  if (!blobs.length) return { gltf, bin }
  // Fuera lo que ya va dentro de lo comprimido, con todo lo demás en su sitio
  const parts: Uint8Array[] = [], place = new Map<number, number>(), bufferViews: any[] = []
  let at = 0
  const add = (b: Uint8Array, v: object): number => { const pad = (4 - (b.length % 4)) % 4; bufferViews.push({ ...v, buffer: 0, byteOffset: at, byteLength: b.length }); parts.push(b, new Uint8Array(pad)); at += b.length + pad; return bufferViews.length - 1 }
  const dead = new Set([...gone].filter((i) => !kept.has(i)).map((i) => gltf.accessors[i].bufferView)), alive = accessors.map((a, i) => !(gone.has(i) && !kept.has(i)) && a), number = new Map<number, number>(), out: any[] = []
  views.forEach((v, i) => { if (!dead.has(i)) { const { buffer: _b, byteOffset, byteLength, ...rest } = v; place.set(i, add(bin.subarray(byteOffset, byteOffset + byteLength), rest)) } })
  blobs.forEach((b, i) => place.set(views.length + i, add(b, {})))
  alive.forEach((a, i) => { if (a) number.set(i, out.push({ ...a, ...(a.bufferView !== undefined ? { bufferView: place.get(a.bufferView) } : {}), ...(a.sparse ? { sparse: { ...a.sparse, indices: { ...a.sparse.indices, bufferView: place.get(a.sparse.indices.bufferView) }, values: { ...a.sparse.values, bufferView: place.get(a.sparse.values.bufferView) } } } : {}) }) - 1) })
  const to = (i: number): number => number.get(i)!, each = (o: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(o).map(([k, i]) => [k, to(i)]))
  return {
    gltf: {
      ...gltf, accessors: out, bufferViews,
      meshes: meshes.map((m: any) => ({ ...m, primitives: m.primitives.map((p: any) => ({ ...p, attributes: each(p.attributes), indices: to(p.indices), ...(p.targets ? { targets: p.targets.map(each) } : {}), ...(p.extensions?.[DRACO] ? { extensions: { ...p.extensions, [DRACO]: { ...p.extensions[DRACO], bufferView: place.get(p.extensions[DRACO].bufferView) } } } : {}) })) })),
      ...(gltf.skins ? { skins: gltf.skins.map((s: any) => (s.inverseBindMatrices === undefined ? s : { ...s, inverseBindMatrices: to(s.inverseBindMatrices) })) } : {}),
      ...(gltf.animations ? { animations: gltf.animations.map((a: any) => ({ ...a, samplers: a.samplers.map((s: any) => ({ ...s, input: to(s.input), output: to(s.output) })) })) } : {}),
      ...(gltf.images ? { images: gltf.images.map((i: any) => (i.bufferView === undefined ? i : { ...i, bufferView: place.get(i.bufferView) })) } : {}),
      extensionsUsed: [...new Set([...(gltf.extensionsUsed ?? []), DRACO])].sort(), extensionsRequired: [...new Set([...(gltf.extensionsRequired ?? []), DRACO])].sort(), buffers: [{ byteLength: at }],
    },
    bin: Buffer.concat(parts),
  }
}

/** Un .gltf de texto, con su .bin y sus imágenes al lado. Dice qué archivos ha escrito además de él. */
export function writeParts(file: string, gltf: any, bin: Buffer): { bytes: number; files: string[] } {
  const name = basename(file).replace(/\.gltf$/i, ""), here = dirname(file), files: string[] = [], keep: any[] = [], where = new Map<number, number>(), parts: Uint8Array[] = []
  let at = 0, bytes = 0
  const put = (as: string, data: Uint8Array): string => { writeSafe(join(here, as), Buffer.from(data.buffer, data.byteOffset, data.byteLength)); files.push(as); bytes += data.length; return encodeURIComponent(as) }
  const inside = new Set((gltf.images ?? []).map((i: any) => i.bufferView))
  const slab = (x: any): Buffer => bin.subarray(x.byteOffset ?? 0, (x.byteOffset ?? 0) + x.byteLength), add = (b: Buffer): number => { const from = at, pad = (4 - (b.length % 4)) % 4; parts.push(b, new Uint8Array(pad)); at += b.length + pad; return from }
  gltf.bufferViews.forEach((v: any, i: number) => {
    if (inside.has(i)) return
    where.set(i, keep.length)
    const x = v.extensions?.[EXT]
    keep.push(x ? { ...v, extensions: { ...v.extensions, [EXT]: { ...x, byteOffset: add(slab(x)) } } } : { ...v, byteOffset: add(slab(v)) })
  })
  const as = (i: number): number => where.get(i)!, taken = new Set<string>()
  const images = gltf.images?.map(({ bufferView, ...i }: any) => {
    if (bufferView === undefined) return i
    const end = i.mimeType === "image/jpeg" ? "jpg" : "png", own = `${name}-${String(i.name ?? "imagen").replace(/[^\p{L}\p{N}._-]+/gu, "_")}`
    let label = `${own}.${end}`
    for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${own}-${n}.${end}`
    taken.add(label.toLowerCase())
    return { ...(i.name ? { name: i.name } : {}), uri: put(label, slab(gltf.bufferViews[bufferView])) }
  })
  const accessors = gltf.accessors.map((a: any) => ({ ...a, ...(a.bufferView !== undefined ? { bufferView: as(a.bufferView) } : {}), ...(a.sparse ? { sparse: { ...a.sparse, indices: { ...a.sparse.indices, bufferView: as(a.sparse.indices.bufferView) }, values: { ...a.sparse.values, bufferView: as(a.sparse.values.bufferView) } } } : {}) }))
  const data = Buffer.concat(parts), uri = data.length ? put(`${name}.bin`, data) : undefined
  const text = Buffer.from(JSON.stringify({ ...gltf, accessors, bufferViews: keep, ...(images ? { images } : {}), buffers: [{ byteLength: data.length, ...(uri ? { uri } : {}) }, ...gltf.buffers.slice(1)] }), "utf8")
  writeSafe(file, text)
  return { bytes: bytes + text.length, files }
}
