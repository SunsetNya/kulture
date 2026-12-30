// Comprimir y descomprimir. Todo pasa por la compuerta de los hilos (threads.ts): Node no aguanta que corten a uno que está empezando con esto.

import * as z from "node:zlib"
import { uncut } from "./threads.ts"

type Any = (...a: any[]) => any
const safe = <F extends Any>(f: F): F => ((...a: Parameters<F>) => uncut(() => f(...a))) as F
/** Las que contestan luego: solo se protege arrancarlas, que es cuando se rompe. */
const later = <O>(f: Any) => (data: NodeJS.ArrayBufferView, options: O = {} as O): Promise<Buffer> => new Promise((ok, fail) => uncut(() => f(data, options, (e: Error | null, out: Buffer) => (e ? fail(e) : ok(out)))))

export const { constants, crc32 } = z
export const deflateSync = safe(z.deflateSync), inflateSync = safe(z.inflateSync), deflateRawSync = safe(z.deflateRawSync), inflateRawSync = safe(z.inflateRawSync), gunzipSync = safe(z.gunzipSync)
export const zstdCompressSync = safe(z.zstdCompressSync), zstdDecompressSync = safe(z.zstdDecompressSync)
export const gzip = later<z.ZlibOptions>(z.gzip), zstdCompress = later<z.ZstdOptions>(z.zstdCompress), zstdDecompress = later<z.ZstdOptions>(z.zstdDecompress)
