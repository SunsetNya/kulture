// El hilo de las simulaciones: una detrás de otra, con la tarjeta abierta para él. Sin nada que hacer un rato, la suelta y se va.

import { receiveMessageOnPort } from "node:worker_threads"
import { KultureError } from "../core/errors.ts"
import { given } from "../core/threads.ts"
import { FULL, burnGas } from "../gpu/gas.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../gpu/device.ts"
import { GasReel } from "./film.ts"
import { ALIVE, DONE, type GasMade, type GasOrder, type GasTally } from "./simulate.ts"

const { port, signal, gone } = given<{ port: import("node:worker_threads").MessagePort; signal: Int32Array; gone: Int32Array }>()
/** En qué fotograma se mira si sale algo. */
const EARLY = 6
/** Lo que se queda sin que nadie llame. */
const REST = 20_000

async function make({ job, blend, glows, fades = 0 }: GasOrder): Promise<GasMade> {
  const gpu = await openGpu(port)
  if (!gpu) throw new KultureError("unsupported", `El humo y el fuego se simulan en la tarjeta gráfica, y aquí no hay: ${gpuUnavailableReason()}.`, { hint: 'Sin ella, volume.create { look: "fire" } o "smoke" los hace sin simular.' })
  const tally: GasTally[] = [], early: Uint8Array[] = [], count = job.frames - blend
  let reel: GasReel | null = null, cells: [number, number, number] = [0, 0, 0], best = 0, most = 0, deep = 0
  const { steps } = await burnGas(gpu, job, async (k, raw, n) => {
    Atomics.add(signal, ALIVE, 1)
    cells = [...n]
    reel ??= new GasReel(n, glows)
    if (k < blend) return void early.push(raw)
    const i = k - blend, late = i - (count - blend)
    // Al final se va pareciendo a lo que había antes de empezar
    if (blend && late >= 0) melt(raw, early[late], (late + 1) / (blend + 1))
    const gone = fades ? Math.max(0, (i - (count - 1 - fades)) / fades) : 0
    if (gone > 0) wane(raw, (1 - gone) ** 1.5)
    const { depth, ...t } = measure(raw, n, !!job.floor)
    const shows = t.light > 0 ? t.light : t.smoke
    if (shows > most) (most = shows), (best = i)
    if (depth > deep) deep = depth
    tally.push(t)
    // Algo tapado del todo no va a salir luego: que no se espere al final para decirlo
    if (i === EARLY && !tally.some((x) => x.smoke > 0 || x.light > 0)) throw new KultureError("no_effect", "")
    reel.add(raw)
    if (i % 8 === 7) await reel.settle()
  })
  const film = await reel!.done()
  return { ...film, deep: (deep * Math.max(...job.size)) / job.cells, best, cells, steps, tally }
}
const ROOT = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2)
/** Mezcla un fotograma con otro, en su sitio. */
function melt(a: Uint8Array, b: Uint8Array, w: number): void {
  for (let i = 0; i < a.length; i += 2) {
    const p = a[i], q = b[i], h = a[i + 1], g = b[i + 1]
    if (p !== q) a[i] = Math.sqrt(p * p * (1 - w) + q * q * w) + 0.5
    if (h !== g) a[i + 1] = h * (1 - w) + g * w + 0.5
  }
}
/** Deja en un fotograma esa parte de su humo y de su calor. */
function wane(a: Uint8Array, k: number): void {
  const less = Uint8Array.from({ length: 256 }, (_, v) => Math.round(v * Math.sqrt(k)))
  for (let i = 0; i < a.length; i++) a[i] = less[a[i]]
}
/** Lo que se cuenta de un fotograma. `depth`: celdas del humo más denso que se cruzan mirando de frente, de media en su parte espesa. */
function measure(raw: Uint8Array, [nx, ny, nz]: readonly number[], floor: boolean): GasTally & { depth: number } {
  const words = new Uint16Array(raw.buffer, raw.byteOffset, nx * ny * nz), columns = new Float32Array(nx * nz)
  let smoke = 0, light = 0, top = 0, tip = 0, rim = 0, x0 = nx, x1 = 0
  for (let z = 0, i = 0; z < nz; z++) {
    const side = z > nz - 9 || (!floor && z < 9)
    for (let y = 0; y < ny; y++) {
      const edge = side || y < 9 || y > ny - 10
      for (let x = 0; x < nx; x++, i++) {
        const w = words[i]
        if (!w) continue
        const s = ROOT[w & 255], h = w >> 8
        smoke += s
        columns[x + nx * z] += s
        if (edge || x < 9 || x > nx - 10) rim += s
        if (h >= 36) { light += h * h * h * 1e-6; if (h >= 50) tip = z + 1 }
        if (s * FULL > 0.03 || h >= 50) { top = z + 1; if (x < x0) x0 = x; if (x > x1) x1 = x }
      }
    }
  }
  let most = 0, sum = 0, n = 0
  for (const c of columns) if (c > most) most = c
  for (const c of columns) if (c >= most / 2 && c > 0) (sum += c), n++
  return { smoke, light, top, tip, wide: Math.max(0, x1 - x0 + 1), rim, depth: n ? sum / n : 0 }
}

let timer: ReturnType<typeof setTimeout> | undefined, busy = false
const rest = (): void => { clearTimeout(timer); timer = setTimeout(async () => { Atomics.store(gone, 0, 1); const late = receiveMessageOnPort(port); if (late) { Atomics.store(gone, 0, 0); return void serve(late.message as GasOrder) } await closeGpu(port); port.close(); process.exit(0) }, REST) }
async function serve(order: GasOrder): Promise<void> {
  busy = true
  clearTimeout(timer)
  try {
    port.postMessage({ made: await make(order) })
  } catch (e) {
    const k = e instanceof KultureError ? (e.toJSON() as { code: string; message: string } & Record<string, unknown>) : null
    port.postMessage({ error: k ? { code: k.code, message: k.message, extra: { ...(k.path ? { path: k.path } : {}), ...(k.hint ? { hint: k.hint } : {}) } } : { code: "internal", message: `La simulación ha fallado: ${(e as Error).message}` } })
  }
  Atomics.store(signal, DONE, 1)
  Atomics.notify(signal, DONE)
  busy = false
  rest()
}
port.on("message", (order: GasOrder) => { if (!busy) void serve(order) })
