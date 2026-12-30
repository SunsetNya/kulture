// Demostración: cuatro agentes modelan a la vez un guerrero con armadura, cada uno su parte.
// Abre el visor (npm start, o node src/cli.ts open) y lanza:  npm run demo
// Es también un ejemplo de cómo usa Kulture una IA: lotes con título, piezas con nombre, colocación por
// relación, simetría duplicando en espejo, y una mirada al final para comprobar el resultado.

import { call, ensureServer, BASE } from "../src/client.ts"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const PAUSE = Number(process.env.KULTURE_DEMO_PAUSE ?? 650)

function agente(name: string) {
  return async (label: string, ops: Record<string, unknown>[]) => {
    const r = await call("do", { agent: name, label, ops })
    if (!r.ok) {
      console.error(`✖ ${name} · ${label}:`, JSON.stringify(r.error))
      throw new Error(r.error.message)
    }
    console.log(`✔ ${name} · ${label} (${ops.length} operaciones, ${r.ms} ms)`)
    await sleep(PAUSE)
    return r
  }
}

/** Crea una pieza en el lado izquierdo del personaje (+X) y su gemela reflejada en el derecho. */
const pareja = (op: Record<string, unknown>, name: string) => [
  { ...op, name: `${name}.l` },
  { op: "object.duplicate", target: `${name}.l`, name: `${name}.r`, mirror: "x" },
]

await ensureServer()
await call("io", { action: "new", name: "guerrero", agent: "director", force: true })
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

// ------------------------------------------------------------------ escultor: el cuerpo
async function cuerpo() {
  const hacer = agente("escultor")
  await hacer("Bloqueo del tronco", [
    { op: "mesh.box", name: "torso", size: [0.42, 0.24, 0.5], segments: [2, 1, 3], at: [0, 0, 1.37] },
    { op: "mesh.deform", target: "torso", kind: "taper", axis: "z", start: 0.76, end: 1.14 },
    { op: "modifier.add", target: "torso", type: "subdivision", levels: 2 },
    { op: "mesh.box", name: "pelvis", size: [0.34, 0.22, 0.2], segments: [2, 1, 1], on: { object: "torso", side: "bottom", gap: -0.03 } },
    { op: "modifier.add", target: "pelvis", type: "subdivision", levels: 2 },
  ])
  await hacer("Cuello y cabeza", [
    { op: "mesh.cylinder", name: "cuello", radius: 0.055, height: 0.12, segments: 16, on: { object: "torso", side: "top", gap: -0.04 } },
    { op: "mesh.sphere", name: "cabeza", radius: 0.115, kind: "quad", segments: 6, on: { object: "cuello", side: "top", gap: -0.03 } },
    { op: "mesh.transform", target: "cabeza", scale: [0.92, 1.06, 1.1] },
  ])
  await hacer("Brazos", [
    ...pareja({ op: "mesh.capsule", radius: 0.06, height: 0.36, at: [0.29, 0, 1.42], rotate: [0, -9, 0] }, "brazo"),
    ...pareja({ op: "mesh.capsule", radius: 0.05, height: 0.34, at: [0.335, 0, 1.11], rotate: [0, -4, 0] }, "antebrazo"),
    ...pareja({ op: "mesh.box", size: [0.07, 0.09, 0.11], segments: [1, 1, 2], at: [0.35, -0.005, 0.9] }, "mano"),
  ])
  await hacer("Piernas", [
    ...pareja({ op: "mesh.capsule", radius: 0.085, height: 0.48, at: [0.1, 0, 0.72], rotate: [0, -3, 0] }, "muslo"),
    ...pareja({ op: "mesh.capsule", radius: 0.065, height: 0.46, at: [0.11, 0, 0.32] }, "espinilla"),
    ...pareja({ op: "mesh.box", size: [0.11, 0.27, 0.1], segments: [1, 2, 1], at: [0.11, -0.05, 0.05] }, "bota"),
    { op: "mesh.transform", target: "bota.l", faces: { where: "c.y < -0.1" }, scale: [0.8, 1, 0.6], move: [0, 0, -0.015] },
    { op: "mesh.transform", target: "bota.r", faces: { where: "c.y < -0.1" }, scale: [0.8, 1, 0.6], move: [0, 0, -0.015] },
  ])
}

// ------------------------------------------------------------------ armero: la armadura y el casco
async function armadura() {
  const hacer = agente("armero")
  await sleep(1500)
  await hacer("Peto", [
    { op: "mesh.box", name: "peto", size: [0.47, 0.3, 0.36], segments: [2, 1, 2], at: [0, -0.005, 1.45] },
    { op: "mesh.deform", target: "peto", kind: "taper", axis: "z", start: 0.82, end: 1.1 },
    { op: "mesh.inset", target: "peto", faces: "front", amount: 0.03, depth: -0.012, mode: "region", tag: "panel" },
    { op: "mesh.extrude", target: "peto", faces: { and: ["front", { where: "Math.abs(c.x) < 0.2 && c.z > -0.05" }] }, distance: 0.02, scale: 0.85, tag: "pecho" },
    { op: "modifier.add", target: "peto", type: "subdivision", levels: 1 },
  ])
  await hacer("Hombreras con púas", [
    ...pareja({ op: "mesh.sphere", radius: 0.115, kind: "quad", segments: 5, at: [0.3, 0, 1.6] }, "hombrera"),
    { op: "mesh.transform", target: "hombrera.l", scale: [1.25, 1.15, 0.72], rotate: [0, 18, 0] },
    { op: "mesh.transform", target: "hombrera.r", scale: [1.25, 1.15, 0.72], rotate: [0, -18, 0] },
    ...pareja({ op: "mesh.cylinder", radius: 0.035, radiusTop: 0, height: 0.22, segments: 10, at: [0.39, 0, 1.7], rotate: [0, 38, 0] }, "pua"),
    ...pareja({ op: "mesh.cylinder", radius: 0.028, radiusTop: 0, height: 0.15, segments: 10, at: [0.33, -0.09, 1.68], rotate: [40, 25, 0] }, "pua-frontal"),
  ])
  await hacer("Cinturón y faldones", [
    { op: "mesh.torus", name: "cinturon", radius: 0.19, tube: 0.035, segments: 28, sides: 8, at: [0, 0, 1.1] },
    { op: "object.transform", target: "cinturon", scale: [1, 0.7, 1] },
    ...pareja({ op: "mesh.box", size: [0.15, 0.02, 0.26], segments: [1, 1, 2], at: [0.11, -0.13, 0.93], rotate: [-8, 0, 0] }, "faldon"),
    { op: "mesh.transform", target: "faldon.l", faces: "bottom", scale: [0.45, 1, 1] },
    { op: "mesh.transform", target: "faldon.r", faces: "bottom", scale: [0.45, 1, 1] },
    ...pareja({ op: "mesh.box", size: [0.02, 0.17, 0.24], segments: [1, 1, 2], at: [0.2, 0, 0.94], rotate: [0, -10, 0] }, "faldon-lado"),
  ])
  await hacer("Guanteletes y grebas", [
    ...pareja({ op: "mesh.cylinder", radius: 0.058, radiusTop: 0.078, height: 0.22, segments: 14, rings: 2, at: [0.335, 0, 1.12], rotate: [0, -4, 0] }, "guantelete"),
    ...pareja({ op: "mesh.cylinder", radius: 0.07, radiusTop: 0.092, height: 0.34, segments: 14, rings: 2, at: [0.11, 0, 0.33] }, "greba"),
    ...pareja({ op: "mesh.sphere", radius: 0.075, kind: "quad", segments: 4, at: [0.11, -0.06, 0.54] }, "rodillera"),
    { op: "mesh.transform", target: "rodillera.l", scale: [0.9, 0.7, 1.15] },
    { op: "mesh.transform", target: "rodillera.r", scale: [0.9, 0.7, 1.15] },
  ])
  await hacer("Casco con cuernos", [
    { op: "mesh.lathe", name: "casco", profile: [[0.128, 0], [0.138, 0.07], [0.128, 0.15], [0.09, 0.215], [0.04, 0.25], [0, 0.262]], segments: 20, at: [0, 0.005, 1.7], anchor: "bottom" },
    { op: "mesh.cylinder", name: "cresta", radius: 0.022, radiusTop: 0, height: 0.3, segments: 8, on: { object: "casco", side: "top", gap: -0.03 } },
    ...pareja({ op: "mesh.tube", path: [[0, 0, 0], [0.07, 0, 0.02], [0.13, 0, 0.09], [0.15, 0, 0.2], [0.12, -0.02, 0.31]], radius: [0.03, 0.028, 0.021, 0.012, 0], segments: 10, at: [0.11, 0, 1.84] }, "cuerno"),
    { op: "mesh.box", name: "visor", size: [0.16, 0.02, 0.02], at: [0, -0.128, 1.8] },
  ])
}

// ------------------------------------------------------------------ herrero: la espada
async function espada() {
  const hacer = agente("herrero")
  await sleep(2600)
  await hacer("Hoja de la espada", [
    { op: "mesh.box", name: "hoja", size: [0.055, 0.012, 0.86], segments: [2, 1, 6], at: [-0.36, -0.07, 0.88], anchor: "top" },
    { op: "mesh.transform", target: "hoja", faces: { where: "Math.abs(c.x) > 0.02" }, scale: [1, 0.25, 1] },
    { op: "mesh.transform", target: "hoja", faces: { where: "c.z < -0.38" }, scale: [0.12, 1, 1], pivot: [0, 0, -0.43] },
  ])
  await hacer("Guarda, empuñadura y pomo", [
    { op: "mesh.box", name: "guarda", size: [0.2, 0.03, 0.03], segments: [4, 1, 1], on: { object: "hoja", side: "top", gap: -0.005 } },
    { op: "mesh.transform", target: "guarda", faces: { where: "Math.abs(c.x) > 0.06" }, move: [0, 0, -0.02], scale: [1, 0.7, 0.7] },
    { op: "mesh.cylinder", name: "empunadura", radius: 0.016, height: 0.16, segments: 12, on: { object: "guarda", side: "top", gap: -0.004 } },
    { op: "mesh.sphere", name: "pomo", radius: 0.028, kind: "ico", subdivisions: 1, on: { object: "empunadura", side: "top", gap: -0.01 } },
    { op: "object.empty", name: "espada", at: [-0.36, -0.07, 0.9], children: ["hoja", "guarda", "empunadura", "pomo"] },
  ])
}

// ------------------------------------------------------------------ sastre: la capa
async function capa() {
  const hacer = agente("sastre")
  await sleep(4200)
  await hacer("Paño de la capa", [
    { op: "mesh.plane", name: "capa", size: [0.62, 1.34], segments: [8, 14] },
    { op: "mesh.deform", target: "capa", kind: "taper", axis: "y", start: 1.5, end: 0.78 },
    { op: "mesh.deform", target: "capa", kind: "noise", amount: 0.05, scale: 0.3, seed: 7 },
    { op: "mesh.deform", target: "capa", kind: "bend", axis: "y", toward: "z", angle: -22 },
  ])
  await hacer("Colocar y dar grosor", [
    { op: "object.transform", target: "capa", set: { rotation: [90, 0, 180], position: [0, 0.2, 0.98] } },
    { op: "modifier.add", target: "capa", type: "solidify", thickness: 0.008 },
    { op: "modifier.add", target: "capa", type: "subdivision", levels: 1 },
  ])
}

await Promise.all([cuerpo(), armadura(), espada(), capa()])

// ------------------------------------------------------------------ director: materiales, comprobación y archivos
const dirigir = agente("director")
await dirigir("Materiales", [
  { op: "material.create", name: "acero-oscuro", color: "#262b33", metallic: 1, roughness: 0.36 },
  { op: "material.create", name: "acero", color: "#aab2bd", metallic: 1, roughness: 0.22 },
  { op: "material.create", name: "malla", color: "#1c2127", metallic: 0.2, roughness: 0.8 },
  { op: "material.create", name: "tela", color: "#16202c", roughness: 0.95 },
  { op: "material.create", name: "cuero", color: "#3a2a20", roughness: 0.7 },
  { op: "material.create", name: "brillo", color: "#0b1418", emissive: "#59d8ff", emissiveStrength: 2.5 },
  { op: "material.assign", target: ["torso", "pelvis", "cuello", "cabeza", "brazo.l", "brazo.r", "antebrazo.l", "antebrazo.r", "mano.l", "mano.r", "muslo.l", "muslo.r", "espinilla.l", "espinilla.r"], material: "malla" },
  { op: "material.assign", target: ["peto", "hombrera.l", "hombrera.r", "casco", "guantelete.l", "guantelete.r", "greba.l", "greba.r", "rodillera.l", "rodillera.r", "bota.l", "bota.r", "faldon.l", "faldon.r", "faldon-lado.l", "faldon-lado.r", "cinturon"], material: "acero-oscuro" },
  { op: "material.assign", target: ["pua.l", "pua.r", "pua-frontal.l", "pua-frontal.r", "cuerno.l", "cuerno.r", "cresta", "hoja", "guarda", "pomo"], material: "acero" },
  { op: "material.assign", target: "empunadura", material: "cuero" },
  { op: "material.assign", target: "capa", material: "tela" },
  { op: "material.assign", target: "visor", material: "brillo" },
])
await call("history", { action: "checkpoint", name: "guerrero-terminado", agent: "director" })
const vista = await call("look", { agent: "director" })
console.log("Vista de comprobación:", vista.ok ? `${vista.info.views.length} vistas` : vista.error?.message)
const salud = await call("ask", { what: "health", agent: "director" })
const malas = Object.entries(salud.health as Record<string, { ok: boolean }>).filter(([, h]) => !h.ok).map(([id]) => id)
console.log(malas.length ? `Mallas con avisos: ${malas.join(", ")}` : "Todas las mallas están sanas.")
const escena = await call("ask", { what: "scene", agent: "director" })
console.log(`Escena: ${escena.totals.objects} objetos, ${escena.totals.faces} caras, altura ${escena.bounds.size[2]} m`)
console.log(JSON.stringify(await call("io", { action: "save", agent: "director" })))
console.log(JSON.stringify(await call("io", { action: "export", format: "glb", agent: "director" })))
