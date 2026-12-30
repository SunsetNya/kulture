// Leer los sombreadores (wgsl/) y compilarlos, una vez cada uno.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import type { Gpu } from "./device.ts"

/** Unos cuantos sombreadores en un texto, en orden. */
export const shaderText = (files: readonly string[]): string => files.map((f) => `// ==== ${f}.wgsl\n${readFileSync(new URL(`./wgsl/${f}.wgsl`, import.meta.url), "utf8")}`).join("\n")

/** La geometría de un fotograma para otro sombreador: los archivos que saben leerla y los búferes que tocan, cada uno con su número y su uso. */
export type Geometry = { name: string; code: string; bindings: [binding: number, type: string, buffer: any][] }

/** Compila un sombreador y da los errores con su línea y su texto (los de Dawn solos no dicen de qué archivo son). */
export async function compile(gpu: Gpu, name: string, code: string, entry: string, layout: any, constants?: Record<string, number>): Promise<any> {
  const key = `${name}:${entry}${constants ? JSON.stringify(constants) : ""}`
  let p = gpu.pipelines.get(key)
  if (!p) {
    p = (async () => {
      const module = gpu.device.createShaderModule({ code, label: name })
      const info = await module.getCompilationInfo()
      const bad = info.messages.filter((m: any) => m.type === "error")
      if (bad.length) {
        const lines = code.split("\n")
        const where = (n: number) => {
          // La línea del texto unido → archivo y línea
          let file = name, at = n
          for (let i = n - 1; i >= 0; i--) if (lines[i].startsWith("// ==== ")) {
            file = lines[i].slice(8)
            at = n - i - 1
            break
          }
          return `${file}:${at}`
        }
        throw new KultureError("internal", `El sombreador "${name}" no compila:\n${bad.slice(0, 8).map((m: any) => `  ${where(m.lineNum)}  ${m.message}\n    ${lines[m.lineNum - 1]?.trim() ?? ""}`).join("\n")}`)
      }
      return gpu.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: entry, ...(constants ? { constants } : {}) }, label: key })
    })()
    gpu.pipelines.set(key, p)
    p.catch(() => gpu.pipelines.delete(key))
  }
  return p
}
