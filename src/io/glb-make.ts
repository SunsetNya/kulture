// Un GLB que se va haciendo: lo que sale de leer un FBX o un USD, para que lo lea quien lee los glTF.

import type { Mat4 } from "../math/vec.ts"

/** La matriz de un nodo de glTF: su sitio, su giro y su tamaño. */
export function trs(t: readonly number[], q: readonly number[], s: readonly number[]): Mat4 {
  const l = Math.hypot(...q) || 1, [x, y, z, w] = q.map((v) => v / l)
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]
}

export class Glb {
  readonly json: any = { asset: { version: "2.0", generator: "Kulture" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [], materials: [], textures: [], images: [], samplers: [{ wrapS: 10497, wrapT: 10497 }], skins: [], animations: [] }
  private parts: Buffer[] = []
  private size = 0
  view(b: Buffer): number {
    this.json.bufferViews.push({ buffer: 0, byteOffset: this.size, byteLength: b.length })
    const pad = (4 - (b.length % 4)) % 4
    this.parts.push(b, Buffer.alloc(pad))
    this.size += b.length + pad
    return this.json.bufferViews.length - 1
  }
  add(a: Float32Array | Uint32Array | Uint16Array, type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4", bounds = false): number {
    const per = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type], x: any = { bufferView: this.view(Buffer.from(a.buffer, a.byteOffset, a.byteLength)), componentType: a instanceof Float32Array ? 5126 : a instanceof Uint32Array ? 5125 : 5123, count: a.length / per, type }
    if (bounds) { x.min = new Array(per).fill(Infinity); x.max = new Array(per).fill(-Infinity); for (let i = 0; i < a.length; i++) (x.min[i % per] = Math.min(x.min[i % per], a[i])), (x.max[i % per] = Math.max(x.max[i % per], a[i])) }
    this.json.accessors.push(x)
    return this.json.accessors.length - 1
  }
  bytes(): Buffer {
    const j = this.json
    j.buffers = [{ byteLength: this.size }]
    for (const k of ["materials", "textures", "images", "skins", "animations", "samplers", "meshes", "accessors", "bufferViews"]) if (!j[k].length && k !== "meshes") delete j[k]
    let text = Buffer.from(JSON.stringify(j))
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)])
    const head = Buffer.alloc(20), mid = Buffer.alloc(8)
    head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + this.size, 8); head.writeUInt32LE(text.length, 12); head.writeUInt32LE(0x4e4f534a, 16)
    mid.writeUInt32LE(this.size, 0); mid.writeUInt32LE(0x004e4942, 4)
    return Buffer.concat([head, text, mid, ...this.parts])
  }
}
