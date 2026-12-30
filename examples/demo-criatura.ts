// Demostración de modelado orgánico: tres agentes levantan a la vez el busto de una criatura con cuernos.
// Primero en ARCILLA (piezas que se funden; todos añaden barro al mismo objeto), después se hornea y se
// ESCULPEN los detalles con trazos. Con el visor abierto:  npm run demo:criatura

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
await call("io", { action: "new", name: "criatura", agent: "director", force: true })
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

const escultor = agente("escultor")
const anatomista = agente("anatomista")
const cornamenta = agente("cornamenta")
const barro = (parts: Record<string, unknown>[]) => [{ op: "clay.add", target: "criatura", parts }]

// ------------------------------------------------------------------ 1. arcilla
await escultor("Cráneo", [
  {
    op: "clay.create", name: "criatura", mirror: "x", blend: 0.035, resolution: 112,
    parts: [{ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.78], radii: [0.115, 0.14, 0.125] }],
  },
])

await Promise.all([
  (async () => {
    await escultor("Hocico y mandíbula", barro([
      { name: "hocico", shape: "capsule", from: [0, -0.1, 1.74], to: [0, -0.22, 1.7], radius: 0.065, radius2: 0.045 },
      { name: "mandibula", shape: "capsule", from: [0, -0.05, 1.68], to: [0, -0.19, 1.655], radius: 0.055, radius2: 0.035 },
    ]))
    await escultor("Pómulos, cejas y orejas", barro([
      { name: "pomulo", shape: "sphere", at: [0.085, -0.07, 1.745], radius: 0.045 },
      { name: "ceja", shape: "capsule", from: [0.025, -0.115, 1.815], to: [0.1, -0.085, 1.825], radius: 0.024, radius2: 0.02 },
      { name: "oreja", shape: "capsule", from: [0.11, 0.02, 1.8], to: [0.2, 0.06, 1.88], radius: 0.03, radius2: 0 },
    ]))
    await escultor("Cuencas, fosas y boca", barro([
      { name: "cuenca", shape: "sphere", at: [0.055, -0.118, 1.79], radius: 0.03, mode: "subtract", blend: 0.015 },
      { name: "fosa", shape: "sphere", at: [0.022, -0.255, 1.715], radius: 0.012, mode: "subtract", blend: 0.006 },
      { name: "boca", shape: "box", at: [0, -0.17, 1.675], size: [0.12, 0.16, 0.012], round: 0.005, rotate: [-8, 0, 0], mode: "subtract", blend: 0.008 },
    ]))
  })(),
  (async () => {
    await sleep(PAUSE * 0.5)
    await anatomista("Cuello", barro([{ name: "cuello", shape: "capsule", from: [0, 0.03, 1.68], to: [0, 0.06, 1.45], radius: 0.085, radius2: 0.105 }]))
    await anatomista("Pecho y hombros", barro([
      { name: "pecho", shape: "ellipsoid", at: [0, 0.05, 1.33], radii: [0.25, 0.16, 0.17] },
      { name: "hombro", shape: "sphere", at: [0.24, 0.05, 1.4], radius: 0.1 },
      { name: "trapecio", shape: "capsule", from: [0.05, 0.06, 1.55], to: [0.2, 0.06, 1.44], radius: 0.06 },
    ]))
  })(),
  (async () => {
    await sleep(PAUSE * 1.2)
    await cornamenta("Base de los cuernos", barro([
      { name: "cuerno1", shape: "capsule", from: [0.07, 0, 1.88], to: [0.12, 0.05, 1.98], radius: 0.035, radius2: 0.03, blend: 0.015 },
      { name: "cuerno2", shape: "capsule", from: [0.12, 0.05, 1.98], to: [0.14, 0.14, 2.06], radius: 0.03, radius2: 0.022, blend: 0.01 },
    ]))
    await cornamenta("Puntas de los cuernos", barro([
      { name: "cuerno3", shape: "capsule", from: [0.14, 0.14, 2.06], to: [0.12, 0.25, 2.08], radius: 0.022, radius2: 0.012, blend: 0.01 },
      { name: "cuerno4", shape: "capsule", from: [0.12, 0.25, 2.08], to: [0.09, 0.33, 2.04], radius: 0.012, radius2: 0, blend: 0.008 },
    ]))
  })(),
])

await call("history", { action: "checkpoint", name: "arcilla", agent: "director" })

// ------------------------------------------------------------------ 2. hornear y esculpir
await escultor("Hornear la arcilla", [{ op: "clay.bake", target: "criatura", resolution: 176 }])

const trazo = (kind: string, path: number[][], radius: number, strength: number, extra: Record<string, unknown> = {}) => ({ op: "sculpt.stroke", target: "criatura", kind, path, radius, strength, ...extra })
const X = { symmetry: "x" }

await Promise.all([
  (async () => {
    await escultor("Arcos de las cejas y puente del hocico", [
      trazo("draw", [[0.02, -0.14, 1.82], [0.06, -0.125, 1.83], [0.105, -0.1, 1.828]], 0.02, 0.008, X),
      trazo("draw", [[0, -0.12, 1.805], [0, -0.18, 1.77], [0, -0.235, 1.745]], 0.022, 0.006),
    ])
    await escultor("Mejillas hundidas y surco de la boca", [
      trazo("draw", [[0.075, -0.115, 1.705]], 0.035, -0.009, X),
      trazo("crease", [[0.035, -0.2, 1.715], [0.07, -0.15, 1.72], [0.09, -0.1, 1.735]], 0.012, 0.004, X),
      { op: "sculpt.grab", target: "criatura", from: [0, -0.265, 1.71], to: [0, -0.285, 1.72], radius: 0.04 },
    ])
  })(),
  (async () => {
    await sleep(PAUSE * 0.5)
    await anatomista("Tendones del cuello y clavículas", [
      trazo("draw", [[0.07, -0.02, 1.66], [0.05, -0.05, 1.56], [0.02, -0.075, 1.47]], 0.02, 0.007, X),
      trazo("draw", [[0.03, -0.06, 1.465], [0.1, -0.05, 1.48], [0.17, -0.02, 1.49]], 0.02, 0.008, X),
    ])
    await anatomista("Esternón y pectorales", [
      trazo("crease", [[0, -0.1, 1.44], [0, -0.115, 1.34], [0, -0.1, 1.24]], 0.03, 0.007),
      trazo("inflate", [[0.1, -0.1, 1.36]], 0.09, 0.012, X),
    ])
  })(),
  (async () => {
    await sleep(PAUSE * 1.1)
    await cornamenta("Rugosidad de los cuernos", [
      { op: "mesh.deform", target: "criatura", kind: "noise", amount: 0.0025, scale: 0.01, seed: 9, faces: "cuerno*" },
      trazo("pinch", [[0.12, 0.05, 1.98], [0.14, 0.14, 2.06], [0.12, 0.25, 2.08]], 0.03, 0.5, X),
    ])
  })(),
])

await anatomista("Textura de la piel", [
  { op: "mesh.deform", target: "criatura", kind: "noise", amount: 0.0022, scale: 0.016, seed: 5, faces: { region: ["pecho", "cuello", "hombro*", "trapecio*"] } },
])

// ------------------------------------------------------------------ 3. ojos y materiales
const pintor = agente("pintor")
await pintor("Ojos", [
  { op: "mesh.sphere", name: "ojo.l", radius: 0.021, at: [0.055, -0.106, 1.79] },
  { op: "object.duplicate", target: "ojo.l", name: "ojo.r", mirror: "x" },
])
await pintor("Materiales", [
  { op: "material.create", name: "piel", color: "#3f6468", roughness: 0.55 },
  { op: "material.create", name: "hueso", color: "bone", roughness: 0.45 },
  { op: "material.create", name: "ojo", color: "#1a1206", emissive: "#ffb84d", emissiveStrength: 2.5 },
  { op: "material.assign", target: "criatura", material: "piel" },
  { op: "material.assign", target: "criatura", material: "hueso", faces: "cuerno*" },
  { op: "material.assign", target: ["ojo.l", "ojo.r"], material: "ojo" },
])

await call("look", { agent: "director", views: ["front", "right", "persp", "persp-left"], focus: "criatura" })
const salud = await call("ask", { what: "health", object: "criatura", agent: "director" })
console.log("Salud de la malla:", JSON.stringify(salud.health.criatura))
console.log(JSON.stringify(await call("io", { action: "save", agent: "director" })))
console.log(JSON.stringify(await call("io", { action: "export", format: "glb", agent: "director" })))
