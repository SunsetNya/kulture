// Un zip: lo que lleva dentro un .3mf y un .usdz.

import { deflateRawSync, inflateRawSync, crc32 } from "../core/zip.ts"

/** Lo que hay en un zip, por su nombre. */
export function unzip(b: Buffer, most = 600e6): Map<string, () => Buffer> {
  let end = b.length - 22
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error("el zip está cortado")
  const out = new Map<string, () => Buffer>()
  for (let i = 0, at = b.readUInt32LE(end + 16); i < b.readUInt16LE(end + 10); i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) throw new Error("el índice del zip está estropeado")
    const how = b.readUInt16LE(at + 10), small = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24), n = b.readUInt16LE(at + 28), name = b.toString("utf8", at + 46, at + 46 + n), from = b.readUInt32LE(at + 42)
    out.set(name, () => {
      if (from + 30 > b.length) throw new Error("el zip está cortado")
      const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28), raw = b.subarray(start, start + small)
      if (size > most) throw new Error(`"${name}" es demasiado grande`)
      return how === 0 ? raw : how === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1024, size) }) : (() => { throw new Error("el zip va comprimido de una manera que no se conoce") })()
    })
    at += 46 + n + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32)
  }
  return out
}

/** Un zip. Sin comprimir y con cada archivo empezando en un múltiplo de 64, se lee sin sacarlo; con `pack`, comprimido y sin huecos. */
export function zipped(files: readonly { name: string; data: Buffer }[], align = 64, pack = false): Buffer {
  const parts: Buffer[] = [], index: Buffer[] = []
  let at = 0
  for (const { name, data: whole } of files) {
    const data = pack ? deflateRawSync(whole) : whole, label = Buffer.from(name, "utf8"), pad = align > 1 ? (align - ((at + 30 + label.length + 4) % align)) % align : 0, extra = align > 1 ? Buffer.alloc(4 + pad) : Buffer.alloc(0), head = Buffer.alloc(30), entry = Buffer.alloc(46), sum = crc32(whole) >>> 0, how = pack ? 8 : 0
    if (extra.length) (extra.writeUInt16LE(0x1986, 0), extra.writeUInt16LE(pad, 2))
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(how, 8); head.writeUInt16LE(0x21, 12); head.writeUInt32LE(sum, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(whole.length, 22); head.writeUInt16LE(label.length, 26); head.writeUInt16LE(extra.length, 28)
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x0800, 8); entry.writeUInt16LE(how, 10); entry.writeUInt16LE(0x21, 14); entry.writeUInt32LE(sum, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(whole.length, 24); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, label, extra, data)
    index.push(entry, label)
    at += 30 + label.length + extra.length + data.length
  }
  const dir = Buffer.concat(index), tail = Buffer.alloc(22)
  tail.writeUInt32LE(0x06054b50, 0); tail.writeUInt16LE(files.length, 8); tail.writeUInt16LE(files.length, 10); tail.writeUInt32LE(dir.length, 12); tail.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, dir, tail])
}
