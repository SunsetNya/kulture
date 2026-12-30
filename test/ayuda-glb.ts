// Un reproductor de GLB para las pruebas, hecho aparte del motor: lee el archivo, pone cada animación en un instante como manda glTF y
// dice dónde queda cada nodo y cada vértice, con los ejes de Kulture (Z arriba).
import assert from "./asegura.ts"
import { readFileSync } from "node:fs"
import { type Mat4, type Vec3, m4 } from "../src/math/vec.ts"

const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as Record<string, number>
const UP: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]

export function glbPlayer(file: string) {
  const buf = readFileSync(file), jl = buf.readUInt32LE(12), gltf = JSON.parse(buf.subarray(20, 20 + jl).toString("utf8")), bin = buf.subarray(28 + jl)
  const read = (i: number): number[] => {
    const a = gltf.accessors[i], n = SIZE[a.type], out = new Array(a.count * n).fill(0), get = (view: number, at: number, type: number, k: number) => {
      const o = (gltf.bufferViews[view].byteOffset ?? 0) + at
      return type === 5126 ? bin.readFloatLE(o + k * 4) : type === 5125 ? bin.readUInt32LE(o + k * 4) : type === 5123 ? bin.readUInt16LE(o + k * 2) : bin.readUInt8(o + k)
    }
    // Los datos pueden venir entremezclados: cada elemento, a `byteStride` del anterior
    const stride = a.bufferView === undefined ? undefined : gltf.bufferViews[a.bufferView].byteStride
    if (a.bufferView !== undefined) for (let k = 0; k < out.length; k++) out[k] = get(a.bufferView, (a.byteOffset ?? 0) + (stride ? Math.floor(k / n) * stride : 0), a.componentType, stride ? k % n : k)
    if (a.sparse) for (let s = 0; s < a.sparse.count; s++) {
      const v = get(a.sparse.indices.bufferView, 0, a.sparse.indices.componentType, s)
      for (let c = 0; c < n; c++) out[v * n + c] = get(a.sparse.values.bufferView, 0, 5126, s * n + c)
    }
    return out
  }
  const memo = new Map<number, number[]>(), nums = (i: number) => memo.get(i) ?? (memo.set(i, read(i)), memo.get(i)!)
  const parent = new Map<number, number>()
  gltf.nodes.forEach((n: any, i: number) => n.children?.forEach((c: number) => parent.set(c, i)))
  const find = (name: string): number => { const i = gltf.nodes.findIndex((n: any) => n.name === name); assert.ok(i >= 0, `en el archivo está ${name}`); return i }
  /** Lo que vale un canal en un instante: entre dos claves, en línea recta o por el giro más corto. */
  const channel = (anim: number | null, match: (target: any) => boolean, t: number): number[] | null => {
    const a = anim === null ? null : gltf.animations[anim], ch = a?.channels.find((c: any) => match(c.target))
    if (!ch) return null
    const s = a.samplers[ch.sampler], T = nums(s.input), V = nums(s.output), cubic = s.interpolation === "CUBICSPLINE", n = V.length / T.length / (cubic ? 3 : 1), i = Math.max(0, T.findLastIndex((x: number) => x <= t + 1e-7)), j = Math.min(T.length - 1, i + 1), u = j > i ? Math.min(1, Math.max(0, (t - T[i]) / (T[j] - T[i]))) : 0
    if (cubic) {
      // Tres por clave: con qué velocidad llega, dónde está y con cuál sale
      const get = (k: number, part: number) => V.slice((k * 3 + part) * n, (k * 3 + part + 1) * n), h = T[j] - T[i], [p, m, q, w] = [get(i, 1), get(i, 2), get(j, 1), get(j, 0)]
      const out = p.map((x, k) => x * (1 + 2 * u) * (1 - u) ** 2 + h * m[k] * u * (1 - u) ** 2 + q[k] * u * u * (3 - 2 * u) + h * w[k] * u * u * (u - 1)), l = ch.target.path === "rotation" ? Math.hypot(...out) : 1
      return out.map((x) => x / l)
    }
    const A = V.slice(i * n, i * n + n), B = V.slice(j * n, j * n + n)
    if (s.interpolation === "STEP" || u <= 0) return A
    if (ch.target.path !== "rotation") return A.map((x, k) => x + (B[k] - x) * u)
    let d = A.reduce((x, v, k) => x + v * B[k], 0)
    if (d < 0) (d = -d), B.forEach((v, k) => (B[k] = -v))
    const w = Math.acos(Math.min(1, d)), q = w < 1e-6 ? A : A.map((x, k) => (x * Math.sin((1 - u) * w) + B[k] * Math.sin(u * w)) / Math.sin(w)), l = Math.hypot(...q)
    return q.map((x) => x / l)
  }
  const local = (i: number, anim: number | null, t: number): Mat4 => {
    const n = gltf.nodes[i], get = (path: string, or: number[]) => channel(anim, (x) => x.node === i && x.path === path, t) ?? n[path] ?? or, p = get("translation", [0, 0, 0]), [x, y, z, w] = get("rotation", [0, 0, 0, 1]), s = get("scale", [1, 1, 1])
    return n.matrix ?? [
      (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
      2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, p[0], p[1], p[2], 1,
    ]
  }
  const world = (i: number, anim: number | null, t: number): Mat4 => (parent.has(i) ? m4.mul(world(parent.get(i)!, anim, t), local(i, anim, t)) : local(i, anim, t))
  return {
    gltf, nums, find,
    /** La animación con ese nombre. */
    anim: (name: string): number => { const i = (gltf.animations ?? []).findIndex((a: any) => a.name === name); assert.ok(i >= 0, `hay una animación ${name}: ${(gltf.animations ?? []).map((a: any) => a.name)}`); return i },
    /** Dónde está un nodo en el mundo de Kulture. */
    at: (name: string, anim: number | null = null, t = 0): Vec3 => m4.point(UP, m4.point(world(find(name), anim, t), [0, 0, 0])),
    /** Una dirección suya, en el mundo de Kulture. */
    dir: (name: string, v: Vec3, anim: number | null = null, t = 0): Vec3 => m4.dir(UP, m4.dir(world(find(name), anim, t), v)),
    /** Lo que vale algo a lo que se apunta por su camino ("/cameras/0/perspective/yfov"). */
    pointed: (to: string, anim: number, t: number): number[] | null => channel(anim, (x) => x.path === "pointer" && x.extensions?.KHR_animation_pointer?.pointer === to, t),
    /** Todos los vértices de una pieza, donde se ven: con sus gestos y sus huesos. */
    points: (name: string, anim: number | null = null, t = 0): Vec3[] => {
      const i = gltf.nodes.findIndex((n: any) => n.name === name && n.mesh !== undefined), n = gltf.nodes[i], mesh = gltf.meshes[n.mesh], skin = n.skin === undefined ? null : gltf.skins[n.skin], out: Vec3[] = []
      const on = channel(anim, (x) => x.node === i && x.path === "weights", t) ?? n.weights ?? mesh.weights ?? [], ibm = skin && nums(skin.inverseBindMatrices), M = skin ? skin.joints.map((j: number, k: number) => m4.mul(world(j, anim, t), ibm!.slice(k * 16, k * 16 + 16) as unknown as Mat4)) : [world(i, anim, t)]
      for (const p of mesh.primitives) {
        const P = [...nums(p.attributes.POSITION)], sets = skin ? [0, 1].filter((s) => p.attributes[`JOINTS_${s}`] !== undefined).map((s) => [nums(p.attributes[`JOINTS_${s}`]), nums(p.attributes[`WEIGHTS_${s}`])]) : []
        ;(p.targets ?? []).forEach((x: any, k: number) => on[k] && nums(x.POSITION).forEach((d, c) => (P[c] += d * on[k])))
        for (let v = 0; v < P.length / 3; v++) {
          const q: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], sum: Vec3 = [0, 0, 0]
          if (!skin) sum.splice(0, 3, ...m4.point(M[0], q))
          else for (const [J, W] of sets) for (let c = 0; c < 4; c++) if (W[v * 4 + c]) m4.point(M[J[v * 4 + c]], q).forEach((x, a) => (sum[a] += x * W[v * 4 + c]))
          out.push(m4.point(UP, sum))
        }
      }
      return out
    },
  }
}
/** El punto de la nube que más lejos queda de la otra. */
export const farthest = (from: readonly Vec3[], to: readonly Vec3[]): number => Math.max(...from.map((p) => Math.min(...to.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))))

/** Un glTF que se va llenando: datos, imágenes y nodos. `buffer` lo da como .glb. */
export class Gltf {
  json: any = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{}], images: [], textures: [], samplers: [] }
  bytes = Buffer.alloc(0)
  view(data: Uint8Array): number {
    const at = this.bytes.length
    this.bytes = Buffer.concat([this.bytes, data, Buffer.alloc((4 - (data.length % 4)) % 4)])
    return this.json.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: data.length }) - 1
  }
  real(type: string, data: number[]): number {
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]!
    return this.json.accessors.push({ bufferView: this.view(new Uint8Array(Float32Array.from(data).buffer)), componentType: 5126, type, count: data.length / n }) - 1
  }
  index(data: number[]): number {
    return this.json.accessors.push({ bufferView: this.view(new Uint8Array(Uint16Array.from(data).buffer)), componentType: 5123, type: "SCALAR", count: data.length }) - 1
  }
  texture(image: Uint8Array | string): number {
    this.json.images.push(typeof image === "string" ? { uri: image } : { bufferView: this.view(image), mimeType: "image/png" })
    return this.json.textures.push({ source: this.json.images.length - 1 }) - 1
  }
  /** Un cuadrado de 1 × 1 de pie sobre el origen, mirando al frente (+Z de glTF), con la imagen del derecho. */
  square(material?: number, extra: object = {}): number {
    const attributes = { POSITION: this.real("VEC3", [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), NORMAL: this.real("VEC3", [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), TEXCOORD_0: this.real("VEC2", [0, 1, 1, 1, 1, 0, 0, 0]) }
    return this.json.meshes.push({ name: "cuadrado", primitives: [{ attributes, indices: this.index([0, 1, 2, 0, 2, 3]), ...(material === undefined ? {} : { material }), ...extra }] }) - 1
  }
  buffer(): Buffer {
    this.json.buffers[0].byteLength = this.bytes.length
    let text = Buffer.from(JSON.stringify(this.json))
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 32)])
    const head = Buffer.alloc(20), mid = Buffer.alloc(8)
    head.writeUInt32LE(0x46546c67, 0), head.writeUInt32LE(2, 4), head.writeUInt32LE(28 + text.length + this.bytes.length, 8), head.writeUInt32LE(text.length, 12), head.writeUInt32LE(0x4e4f534a, 16)
    mid.writeUInt32LE(this.bytes.length, 0), mid.writeUInt32LE(0x004e4942, 4)
    return Buffer.concat([head, text, mid, this.bytes])
  }
}
