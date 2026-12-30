// Demostración de acabado: texturas, luces y la imagen final. Parte del soporte de rodamiento de
// `npm run demo:soporte` (hazla antes: deja proyectos/soporte.kulture.json) y tres agentes lo rematan:
// el pintor da capas a los materiales (pintura desconchada en los cantos, grasa en los huecos, torneado),
// el iluminador monta el estudio y el fotógrafo saca el render. Con el visor abierto:  npm run demo:acabado

import { call, ensureServer, BASE } from "../src/client.ts"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const PAUSE = Number(process.env.KULTURE_DEMO_PAUSE ?? 900)

function agente(name: string) {
  return async (label: string, ops: Record<string, unknown>[]) => {
    const r = await call("do", { agent: name, label, ops })
    if (!r.ok) {
      console.error(`✖ ${name} · ${label}:`, JSON.stringify(r.error))
      throw new Error(r.error.message)
    }
    console.log(`✔ ${name} · ${label} (${ops.length} operaciones, ${r.ms} ms)${r.warnings ? " ⚠ " + r.warnings.join(" | ") : ""}`)
    await sleep(PAUSE)
    return r
  }
}

await ensureServer()
const opened = await call("io", { action: "open", file: "soporte.kulture.json", agent: "director", force: true })
if (!opened.ok) {
  console.error("No está el proyecto del soporte. Ejecuta antes:  npm run demo:soporte")
  process.exit(1)
}
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

const pintor = agente("pintor")
const iluminador = agente("iluminador")

// ------------------------------------------------------------------ texturas: capas sobre los materiales que ya tenía
// material.update { layers } sustituye la pila entera: la demostración se puede repetir sin acumular capas
await pintor("Pintura de fundición: piel, desconchones y grasa", [
  { op: "material.update", id: "pintura", layers: [
    { name: "piel-de-naranja", set: { roughness: 0.56, height: 0.00005 }, mask: { noise: { size: 0.004, octaves: 2 }, coverage: 0.5, sharp: 0.1 }, amount: 0.6 },
    { name: "desconchones", set: { color: "#8d9399", metallic: 1, roughness: 0.38, height: -0.0001 }, mask: { edges: { width: 0.0032 }, breakup: 1.5, power: 1.6 } },
    { name: "grasa", set: { color: "#1c1917", metallic: 0, roughness: 0.82 }, mask: { cavity: { width: 0.012 }, breakup: 0.8 }, amount: 0.85 },
  ] },
])
await pintor("Metal mecanizado: marcas de torno", [
  { op: "material.update", id: "mecanizado", layers: [
    { name: "torneado", set: { roughness: 0.46, color: "#b3b8bd" }, mask: { stripes: { size: 0.0011, axis: "y", soft: 0.6 } }, amount: 0.7 },
    { name: "grasa", set: { color: "#2a2520", metallic: 0, roughness: 0.8 }, mask: { noise: { size: 0.02 }, coverage: 0.12, sharp: 0.4 }, amount: 0.7 },
  ] },
])
await pintor("Acero rectificado, tornillos pavonados y latón", [
  { op: "material.update", id: "acero", layers: [{ name: "rectificado", set: { roughness: 0.34 }, mask: { noise: { size: 0.01, stretch: [1, 14, 1], octaves: 2 }, coverage: 0.5, sharp: 0.2 }, amount: 0.7 }] },
  { op: "material.update", id: "pavonado", layers: [{ name: "cantos", set: { color: "#6f747a", roughness: 0.25 }, mask: { edges: { width: 0.0012 }, breakup: 0.5 } }] },
  { op: "material.update", id: "laton", layers: [{ name: "patina", set: { color: "#7a6a3a", roughness: 0.55 }, mask: { noise: { size: 0.006 }, coverage: 0.35, sharp: 0.3 }, amount: 0.7 }] },
])
const tex = await call("ask", { what: "texture", object: "soporte", agent: "pintor" })
for (const s of tex.slots) console.log(`Textura de ${s.material}: color medio ${s.color}, capas ${(s.layers ?? []).map((l: any) => `${l.name} ${l.coverage}`).join(", ")}`)

// ------------------------------------------------------------------ estudio: fondo, luces y cámara en un paso
await iluminador("Estudio: fondo azul, tres luces y cámara", [
  { op: "scene.studio", backdrop: "#1f3a5f", azimuth: 32, elevation: 20, lens: 85, fill: 0.78 },
  { op: "scene.environment", preset: "studio", strength: 0.7 },
])

// ------------------------------------------------------------------ la imagen final
const foto = async (label: string, req: Record<string, unknown>) => {
  console.log(`… fotógrafo · ${label}`)
  let r = await call("render", { agent: "fotografo", ...req })
  while (r.ok && r.status === "running") r = await call("render", { agent: "fotografo", job: r.job, wait: 30 })
  const { objects: _o, ...info } = r.info ?? {}
  console.log(`✔ fotógrafo · ${label}: ${r.status}, ${JSON.stringify(info)}${r.file ? `\n  → ${r.file}` : ""}`)
  return r
}
await foto("Prueba rápida de encuadre y luz", { quality: "preview" })
await sleep(PAUSE)
await foto("Imagen final", { quality: "normal", width: 1280, file: "renders/soporte-acabado.png", wait: 60 })
console.log(JSON.stringify(await call("io", { action: "save", file: "soporte-acabado.kulture.json", agent: "director" })))
