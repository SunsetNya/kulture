// Cliente del motor: lo usan la línea de comandos y el servidor MCP para hablar con el servidor local.
// Si Kulture no está en marcha, lo arranca en segundo plano.

import { spawn } from "node:child_process"
import { COMMAND, ENTRY, ROOT } from "./home.ts"
import { DEFAULT_PORT } from "./server/port.ts"

export const PORT = Number(process.env.KULTURE_PORT) || DEFAULT_PORT
export const BASE = `http://127.0.0.1:${PORT}`

// El plazo es generoso a propósito: mientras el motor prepara un render o hornea texturas puede tardar en
// contestar, y darlo por caído lanzaría un segundo servidor.
export async function isUp(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) })
    return r.ok
  } catch {
    return false
  }
}

/** Se asegura de que el servidor de Kulture está en marcha (lo lanza si hace falta). */
export async function ensureServer(): Promise<void> {
  if (await isUp()) return
  const child = spawn(process.execPath, [ENTRY, "serve", "--port", String(PORT)], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  child.unref()
  // Antes de contestar abre el último proyecto, y uno grande tarda: mientras siga vivo se le espera
  let gone = false
  child.once("exit", () => (gone = true))
  child.once("error", () => (gone = true))
  for (const until = Date.now() + 60_000; !gone && Date.now() < until; ) {
    await new Promise((r) => setTimeout(r, 30))
    if (await isUp()) return
  }
  // Otra orden pudo arrancarlo a la vez: el que sobra se va al ver el puerto ocupado
  if (await isUp()) return
  throw new Error(`No se pudo arrancar Kulture en el puerto ${PORT}. Prueba a lanzarlo a mano: ${COMMAND} serve`)
}

/** `client`: qué programa llama, mientras no haya dicho su nombre. `was`: el que era hasta ahora, cuando se presenta. */
export async function call(name: string, body: Record<string, unknown> = {}, client?: string, was?: string): Promise<any> {
  await ensureServer()
  const r = await fetch(`${BASE}/api/${name}`, { method: "POST", headers: { "Content-Type": "application/json", ...(client ? { "X-Kulture-Client": client } : {}), ...(was ? { "X-Kulture-Was": was } : {}) }, body: JSON.stringify(body) })
  return r.json()
}
