// La tarjeta gráfica desde Node, con la forma de WebGPU. Hay dos maneras de llegar a ella: un proceso aparte (remote.ts), que además traza rayos con
// las unidades que la tarjeta trae para eso, y el paquete opcional `webgpu` (Dawn, el motor de Chrome), que queda de recambio.
// Se abre una sola vez y se comparte: compilar los sombreadores cuesta un par de segundos y después sirven para todo.
// Si no hay tarjeta o no está ninguno de los dos, openGpu() devuelve null y quien llama sigue con el trazador de JavaScript.
//
// KULTURE_GPU elige a mano: "off" (no usarla), "dawn" (sin el proceso aparte), el nombre exacto de un adaptador, o "software" (WARP, que ejecuta los
// sombreadores en el procesador: sirve para comprobar que compilan, pero trazar así es más lento que con los hilos).

import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { goesFirst } from "../core/manners.ts"
import { type RemoteDevice, USAGE, openRemote } from "./remote.ts"

export type Gpu = {
  /** GPUDevice. Sin tipos: el paquete es opcional y puede no estar instalado. */
  device: any
  /** Constantes de WebGPU (GPUBufferUsage, GPUMapMode…), que en Node no son globales. */
  usage: { MAP_READ: number; COPY_SRC: number; COPY_DST: number; STORAGE: number; UNIFORM: number; INDIRECT: number; QUERY_RESOLVE: number }
  mapRead: number
  name: string
  /** true = WARP: lo calcula el procesador. */
  software: boolean
  features: Set<string>
  /** Tamaño máximo de un búfer, en bytes. */
  maxBuffer: number
  /** Motivo por el que se perdió la tarjeta (el controlador se reinició…), o null si sigue viva. */
  lost: string | null
  /** Último error de validación que no atrapó nadie: es un fallo nuestro, y conviene verlo. */
  error: string | null
  /** Sombreadores ya compilados, por nombre. */
  pipelines: Map<string, Promise<any>>
  /** Mantiene viva la instancia de Dawn mientras se use. */
  instance: unknown
  /** La misma tarjeta, si va en su propio proceso y traza rayos por su cuenta. */
  rays: RemoteDevice | null
}

const SOFTWARE = "Microsoft Basic Render Driver"
let opening: Promise<Gpu | null> | null = null
let reason = "aún no se ha intentado"

/** Por qué no hay tarjeta gráfica (para avisar a la IA). */
export const gpuUnavailableReason = (): string => reason

const NATIVE = fileURLToPath(new URL(`../../native/bin/${process.platform}-${process.arch}/kulture-gpu${process.platform === "win32" ? ".exe" : ""}`, import.meta.url))
/** Veces que se ha caído el proceso de la tarjeta: a la segunda se sigue con Dawn. */
let falls = 0
/** La tarjeta en su propio proceso. null si no está, si no arranca o si no sabe trazar rayos: entonces no aporta nada. */
async function apart(checks: boolean): Promise<Gpu | null> {
  if (falls > 1 || !existsSync(NATIVE)) return null
  try {
    const device = await openRemote(NATIVE, checks, goesFirst() ? [2, 1] : [1, 0]), { limits: l, features } = device
    if (!features.has("ray-query") || l.maxStorageBuffersPerShaderStage < 16) {
      device.destroy()
      return null
    }
    return {
      device, instance: null, name: l.name, software: false, usage: USAGE, mapRead: 1, features,
      maxBuffer: Math.min(l.maxBufferSize, l.maxStorageBufferBindingSize), lost: null, error: null, pipelines: new Map(), rays: device,
    }
  } catch (e) {
    falls++
    reason = (e as Error).message.split("\n")[0]
    return null
  }
}
/** Algo ha fallado trabajando con esta tarjeta. true si aún queda otra manera de usarla, y openGpu ya dará esa: otra vez en su proceso, si es que se cayó, o con Dawn. */
export function gpuSpare(gpu: Gpu): boolean {
  if (!gpu.rays) return false
  if (!gpu.lost) {
    falls = 2
    gpu.lost = "se ha dejado por otra"
    gpu.device.destroy()
  }
  return true
}
const watched = (gpu: Gpu): Gpu => {
  gpu.device.lost.then((i: any) => {
    gpu.lost ??= i?.message || i?.reason || "se perdió la tarjeta gráfica"
    if (gpu.rays && i?.reason !== "destroyed") falls++
  })
  gpu.device.addEventListener?.("uncapturederror", (e: any) => {
    gpu.error = e?.error?.message ?? String(e)
  })
  return gpu
}

async function open(): Promise<Gpu | null> {
  const wish = (process.env.KULTURE_GPU ?? "").trim().replace(/^dawn$/, ""), checks = process.env.KULTURE_GPU_CHECKS === "on"
  if (wish === "off") {
    reason = "está apagada con KULTURE_GPU=off"
    return null
  }
  if (!wish && !process.env.KULTURE_GPU?.trim()) {
    const gpu = await apart(checks)
    if (gpu) return watched(gpu)
  }
  let mod: any
  try {
    mod = await import("webgpu")
  } catch (e) {
    reason = `falta el paquete opcional «webgpu» o no funciona aquí (${(e as Error).message.split("\n")[0]})`
    return null
  }
  // Dawn comprueba cada índice de cada lectura, y en un trazador eso es una cuarta parte del tiempo. KULTURE_GPU_CHECKS=on las vuelve a poner
  // para buscar un fallo de los sombreadores: con ellas, un índice malo se recorta en vez de leer lo que haya
  const quick = checks ? [] : ["disable_robustness"]
  /**
   * El trazador se compila dos veces: DXC lo pasa al lenguaje de DirectX y el controlador, de ahí al de la tarjeta. Lo primero no se guarda de una vez
   * a otra, y más de la mitad se le iba en mejorar un código que NVIDIA vuelve a mejorar entero: sin eso tarda la mitad y traza igual de rápido. En las
   * demás tarjetas no está medido, y se deja como estaba.
   */
  const flags = (lazy: boolean): string[] => { const on = [...quick, ...(lazy ? ["d3d_skip_shader_optimizations"] : [])]; return on.length ? [`enable-dawn-features=${on.join(",")}`] : [] }
  const tries: { flags: string[]; options: object }[] = []
  if (wish === "software") tries.push({ flags: [`adapter=${SOFTWARE}`], options: {} })
  else if (wish) tries.push({ flags: [`adapter=${wish}`], options: {} })
  else tries.push({ flags: [], options: { powerPreference: "high-performance" } })
  for (const t of tries) {
    try {
      let instance = mod.create([...t.flags, ...flags(true)]), adapter = await instance.requestAdapter(t.options)
      if (adapter && adapter.info?.vendor !== "nvidia") {
        instance = mod.create([...t.flags, ...flags(false)])
        adapter = await instance.requestAdapter(t.options)
      }
      if (!adapter) continue
      const l = adapter.limits
      // El trazador necesita 6 búferes por sombreador; con menos no cabe
      if (l.maxStorageBuffersPerShaderStage < 8) continue
      const want = ["subgroups", "timestamp-query", "shader-f16", "float32-filterable"].filter((f) => adapter.features.has(f))
      const device = await adapter.requestDevice({
        requiredFeatures: want,
        requiredLimits: {
          maxBufferSize: l.maxBufferSize, maxStorageBufferBindingSize: l.maxStorageBufferBindingSize,
          maxStorageBuffersPerShaderStage: Math.min(l.maxStorageBuffersPerShaderStage, 16),
          maxComputeInvocationsPerWorkgroup: l.maxComputeInvocationsPerWorkgroup, maxComputeWorkgroupStorageSize: l.maxComputeWorkgroupStorageSize,
          maxComputeWorkgroupSizeX: l.maxComputeWorkgroupSizeX, maxComputeWorkgroupSizeY: l.maxComputeWorkgroupSizeY,
        },
      })
      const G = mod.globals
      const info = adapter.info ?? {}
      const software = info.architecture === "warp" || info.isFallbackAdapter === true
      if (software && !wish) {
        reason = "solo hay una por software"
        continue
      }
      const gpu: Gpu = {
        device, instance, name: pretty(info.device) || info.description || "GPU", software,
        usage: G.GPUBufferUsage, mapRead: G.GPUMapMode.READ, features: new Set(want),
        maxBuffer: Math.min(l.maxBufferSize, l.maxStorageBufferBindingSize), lost: null, error: null, pipelines: new Map(), rays: null,
      }
      return watched(gpu)
    } catch (e) {
      reason = (e as Error).message.split("\n")[0]
    }
  }
  if (reason === "aún no se ha intentado") reason = "no se encontró ninguna tarjeta gráfica compatible"
  return null
}

/** Quiénes la están usando: varios motores en el mismo proceso comparten una sola. */
const users = new Set<object>()
const ANYONE = {}
let ready: Gpu | null = null

/** true si ya está abierta y con el trazador compilado: usarla no cuesta espera. */
export const gpuReady = (): boolean => !!ready && !ready.lost && [...ready.pipelines.keys()].some((k) => k.startsWith(ready!.rays ? "oleadas" : "trazador:trace"))

/** Abre la tarjeta gráfica (o devuelve la ya abierta). null si no hay ninguna utilizable. */
export async function openGpu(user: object = ANYONE): Promise<Gpu | null> {
  users.add(user)
  if (opening) {
    const g = await opening
    // Si el controlador la reinició, se vuelve a abrir
    if (!g || !g.lost) return g
    opening = null
  }
  opening = open()
  ready = await opening
  return ready
}

/** Este usuario ya no la necesita. Cuando no queda ninguno se suelta: si no, Node no termina. */
export async function closeGpu(user: object = ANYONE): Promise<void> {
  users.delete(user)
  if (users.size || !opening) return
  const g = await opening
  // Mientras se esperaba pudo llegar otro usuario
  if (users.size) return
  opening = ready = null
  if (!g) return
  g.pipelines.clear()
  try {
    // Soltarla con algo a medias (recién abierta, por ejemplo) tumba el proceso entero
    await Promise.race([g.device.queue.onSubmittedWorkDone(), new Promise((done) => setTimeout(done, 500).unref())])
    g.device.destroy()
  } catch {}
  g.instance = null
}

/** "nvidia-geforce-rtx-5060-laptop-gpu" → "NVIDIA GeForce RTX 5060 Laptop GPU". */
function pretty(device: string | undefined): string {
  const known: Record<string, string> = { nvidia: "NVIDIA", geforce: "GeForce", amd: "AMD", intel: "Intel", rtx: "RTX", gtx: "GTX", gpu: "GPU", uhd: "UHD", rx: "RX", radeon: "Radeon", arc: "Arc" }
  return (device ?? "").split(/[-_ ]+/).filter(Boolean).map((w) => known[w] ?? w[0].toUpperCase() + w.slice(1)).join(" ")
}
