// Demostración de modelado duro: cuatro agentes fabrican un soporte de rodamiento con su eje.
// Todo sale de figuras básicas combinadas con BOOLEANAS (fundir, taladrar, avellanar) y rematadas con BISELES
// (cantos redondeados y chaflanes). Con el visor abierto:  npm run demo:soporte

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
await call("io", { action: "new", name: "soporte", agent: "director", force: true })
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

const fresador = agente("fresador")
const tornero = agente("tornero")
const montador = agente("montador")
const ajustador = agente("ajustador")

// Medidas (metros). El eje del rodamiento va de frente a fondo (eje Y), a 12 cm de altura.
const ALTO = 0.12
const EJE = [90, 0, 0]

await Promise.all([
  // ------------------------------------------------------------------ el cuerpo de fundición
  (async () => {
    await fresador("Base, cuello y alojamiento", [
      { op: "mesh.box", name: "soporte", size: [0.36, 0.14, 0.03], at: [0, 0, 0], anchor: "bottom" },
      { op: "mesh.box", name: "cuello", size: [0.17, 0.14, 0.09], on: { object: "soporte", side: "top" } },
      { op: "mesh.cylinder", name: "alojamiento", radius: 0.092, height: 0.14, segments: 64, rotate: EJE, at: [0, 0, ALTO] },
    ])
    await fresador("Nervios de refuerzo", [
      ...[-1, 1].flatMap((sx) =>
        [-0.045, 0.045].map((y, i) => ({
          op: "mesh.box", name: `nervio.${sx < 0 ? "r" : "l"}${i + 1}`, size: [0.058, 0.016, 0.058], rotate: [0, 45, 0], at: [sx * 0.085, y, 0.03],
        })),
      ),
    ])
    await fresador("Fundir el cuerpo en una pieza", [
      { op: "mesh.boolean", target: "soporte", tool: ["cuello", "alojamiento", "nervio.l1", "nervio.l2", "nervio.r1", "nervio.r2"], mode: "union", tag: "cuerpo" },
    ])
    await fresador("Mandrinar el alojamiento", [
      { op: "mesh.cylinder", name: "mandrino", radius: 0.056, height: 0.3, segments: 64, rotate: EJE, at: [0, 0, ALTO] },
      { op: "mesh.boolean", target: "soporte", tool: "mandrino", mode: "difference", tag: "hueco" },
    ])
    await fresador("Taladros de anclaje avellanados", [
      ...[-0.135, 0.135].flatMap((x, i) => [
        { op: "mesh.cylinder", name: `broca.${i}`, radius: 0.012, height: 0.1, segments: 32, at: [x, 0, 0.015] },
        { op: "mesh.cylinder", name: `avellanador.${i}`, radius: 0.025, height: 0.02, segments: 40, at: [x, 0, 0.032] },
      ]),
      { op: "mesh.boolean", target: "soporte", tool: ["broca.0", "broca.1"], mode: "difference", tag: "taladro" },
      { op: "mesh.boolean", target: "soporte", tool: ["avellanador.0", "avellanador.1"], mode: "difference", tag: "asiento" },
    ])
    await fresador("Conducto de engrase", [
      { op: "mesh.cylinder", name: "broca-fina", radius: 0.006, height: 0.08, segments: 24, at: [0, 0, ALTO + 0.075] },
      { op: "mesh.boolean", target: "soporte", tool: "broca-fina", mode: "difference", tag: "engrase" },
    ])
  })(),

  // ------------------------------------------------------------------ el eje y el rodamiento
  (async () => {
    await sleep(PAUSE * 0.4)
    await tornero("Eje con chaveta", [
      { op: "mesh.cylinder", name: "eje", radius: 0.03, height: 0.36, segments: 48, rotate: EJE, at: [0, -0.02, ALTO] },
      { op: "mesh.box", name: "fresa-chaveta", size: [0.012, 0.09, 0.012], at: [0, -0.155, ALTO + 0.03] },
      { op: "mesh.boolean", target: "eje", tool: "fresa-chaveta", mode: "difference", tag: "chavetero" },
    ])
    await tornero("Pistas del rodamiento", [
      { op: "mesh.cylinder", name: "pista-exterior", radius: 0.056, height: 0.036, segments: 64, rotate: EJE, at: [0, -0.052, ALTO] },
      { op: "mesh.cylinder", name: "vaciado-1", radius: 0.047, height: 0.1, segments: 64, rotate: EJE, at: [0, -0.052, ALTO] },
      { op: "mesh.boolean", target: "pista-exterior", tool: "vaciado-1", mode: "difference", tag: "rodadura" },
      { op: "mesh.cylinder", name: "pista-interior", radius: 0.037, height: 0.036, segments: 64, rotate: EJE, at: [0, -0.052, ALTO] },
      { op: "mesh.cylinder", name: "vaciado-2", radius: 0.03, height: 0.1, segments: 64, rotate: EJE, at: [0, -0.052, ALTO] },
      { op: "mesh.boolean", target: "pista-interior", tool: "vaciado-2", mode: "difference", tag: "rodadura" },
    ])
    const bolas = Array.from({ length: 11 }, (_, i) => {
      const a = (i / 11) * Math.PI * 2
      return { op: "mesh.sphere", name: `bola.${i + 1}`, radius: 0.0062, at: [Math.cos(a) * 0.042, -0.062, ALTO + Math.sin(a) * 0.042] }
    })
    await tornero("Bolas", [...bolas, { op: "object.join", target: bolas.map((b) => b.name), name: "bolas" }])
    await tornero("Chaflanes del eje y de las pistas", [
      { op: "mesh.bevel", target: "eje", edges: { sharp: 60 }, width: 0.003, tag: "chaflan" },
      { op: "mesh.bevel", target: "pista-exterior", width: 0.0015, segments: 2 },
      { op: "mesh.bevel", target: "pista-interior", width: 0.0015, segments: 2 },
    ])
  })(),

  // ------------------------------------------------------------------ tornillería
  (async () => {
    await sleep(PAUSE * 2.2)
    await montador("Tornillo hexagonal", [
      { op: "mesh.cylinder", name: "tornillo.l", radius: 0.019, height: 0.013, segments: 6, at: [0.135, 0, 0.022], anchor: "bottom" },
      { op: "mesh.cylinder", name: "arandela", radius: 0.0225, height: 0.002, segments: 40, at: [0.135, 0, 0.022], anchor: "bottom" },
      { op: "mesh.boolean", target: "tornillo.l", tool: "arandela", mode: "union" },
      { op: "mesh.bevel", target: "tornillo.l", edges: { where: "m.z > 0.006 && angle > 80" }, width: 0.0025, tag: "chaflan" },
    ])
    await montador("Engrasador", [
      { op: "mesh.cylinder", name: "engrasador", radius: 0.009, height: 0.008, segments: 6, at: [0, 0, ALTO + 0.092], anchor: "bottom" },
      { op: "mesh.cylinder", name: "boquilla", radius: 0.005, radiusTop: 0.0032, height: 0.012, segments: 24, on: { object: "engrasador", side: "top", gap: -0.001 } },
      { op: "mesh.sphere", name: "cabeza", radius: 0.0045, on: { object: "boquilla", side: "top", gap: -0.003 } },
      { op: "mesh.boolean", target: "engrasador", tool: ["boquilla", "cabeza"], mode: "union" },
    ])
  })(),
])

await montador("Segundo tornillo", [{ op: "object.duplicate", target: "tornillo.l", name: "tornillo.r", mirror: "x" }])

// ------------------------------------------------------------------ acabado
await ajustador("Redondear los cantos de la fundición", [
  { op: "mesh.bevel", target: "soporte", edges: { and: ["sharp", { not: { of: { region: ["hueco*", "taladro*", "asiento*", "engrase*"] } } }] }, width: 0.004, segments: 3, tag: "canto" },
])
await ajustador("Chaflán de entrada del alojamiento y de los asientos", [
  { op: "mesh.bevel", target: "soporte", edges: { and: [{ sharp: 60 }, { boundaryOf: { region: ["hueco*", "asiento*"] } }] }, width: 0.002, tag: "chaflan" },
])

const pintor = agente("pintor")
await pintor("Pintura y metal", [
  { op: "material.create", name: "pintura", color: "#2e6f8e", roughness: 0.45, metallic: 0.1 },
  { op: "material.create", name: "mecanizado", color: "#c9ced3", roughness: 0.28, metallic: 1 },
  { op: "material.create", name: "acero", color: "#9aa3ab", roughness: 0.22, metallic: 1 },
  { op: "material.create", name: "pavonado", color: "#2b2d31", roughness: 0.4, metallic: 0.9 },
  { op: "material.create", name: "laton", color: "#c9a04a", roughness: 0.3, metallic: 1 },
  { op: "material.assign", target: "soporte", material: "pintura" },
  { op: "material.assign", target: "soporte", material: "mecanizado", faces: { region: ["hueco*", "taladro*", "asiento*", "engrase*", "chaflan"] } },
  { op: "material.assign", target: ["eje", "pista-exterior", "pista-interior", "bolas"], material: "acero" },
  { op: "material.assign", target: ["tornillo.l", "tornillo.r"], material: "pavonado" },
  { op: "material.assign", target: "engrasador", material: "laton" },
])

await call("look", { agent: "director", views: ["front", "right", "persp", "persp-left"] })
const salud = await call("ask", { what: "health", agent: "director" })
for (const [id, h] of Object.entries(salud.health as Record<string, any>)) console.log(`Salud de ${id}: ${h.ok ? "sana" : "CON PROBLEMAS " + JSON.stringify(h.problems)} · ${h.faces} caras`)
console.log(JSON.stringify(await call("io", { action: "save", agent: "director" })))
console.log(JSON.stringify(await call("io", { action: "export", format: "glb", agent: "director" })))
