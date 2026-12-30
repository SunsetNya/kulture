// Demostración de esqueleto y animación. Tres agentes: el escultor hace un muñeco de arcilla con camiseta de rayas,
// el rigger le pone un esqueleto ajustado a su forma (los pesos los deduce el motor) y lo comprueba en números, y el
// animador le hace andar y saludar sin escribir un solo ángulo de hueso a mano: «que el brazo apunte hacia
// atrás», «que la mano llegue aquí con el codo hacia allí», y la otra mitad del paso sale volteando la pose.
// Con el visor abierto:  npm run demo:esqueleto  (en el panel «Animaciones» se reproducen las dos)

import { writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { call, ensureServer, BASE, ROOT } from "../src/client.ts"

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
await call("io", { action: "new", name: "muñeco", agent: "director", force: true })
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

const escultor = agente("escultor")
const rigger = agente("rigger")
const animador = agente("animador")

// ------------------------------------------------------------------ el muñeco: arcilla en T, de pie mirando a −Y
await escultor("Muñeco de arcilla en T", [
  {
    op: "clay.create", name: "cuerpo", mirror: "x", resolution: 112, parts: [
      { name: "torso", shape: "capsule", from: [0, 0, 0.98], to: [0, 0, 1.32], radius: 0.15 },
      { name: "cadera", shape: "ellipsoid", at: [0, 0, 0.93], radii: [0.15, 0.11, 0.1] },
      { name: "cuello", shape: "capsule", from: [0, 0, 1.38], to: [0, 0, 1.5], radius: 0.05 },
      { name: "cabeza", shape: "ellipsoid", at: [0, -0.01, 1.6], radii: [0.1, 0.11, 0.12] },
      { name: "brazo", shape: "capsule", from: [0.19, 0, 1.37], to: [0.47, 0, 1.37], radius: 0.05 },
      { name: "antebrazo", shape: "capsule", from: [0.47, 0, 1.37], to: [0.72, 0, 1.37], radius: 0.042 },
      { name: "mano", shape: "ellipsoid", at: [0.79, 0, 1.37], radii: [0.06, 0.025, 0.045] },
      { name: "muslo", shape: "capsule", from: [0.09, 0, 0.9], to: [0.09, 0, 0.5], radius: 0.07 },
      { name: "pierna", shape: "capsule", from: [0.09, 0, 0.5], to: [0.09, 0, 0.09], radius: 0.055 },
      { name: "pie", shape: "capsule", from: [0.09, 0.02, 0.045], to: [0.09, -0.13, 0.04], radius: 0.045 },
    ],
  },
  { op: "clay.bake", target: "cuerpo" },
  { op: "object.set", target: "cuerpo", smooth: 180 },
])

await escultor("Camiseta de rayas y piel", [
  { op: "material.create", name: "piel", color: "#d9a98a", roughness: 0.55 },
  // Las rayas son una capa evaluada en 3D: al posar, se quedan pegadas a la piel (se evalúan en reposo)
  { op: "layer.add", material: "piel", name: "camiseta", set: { color: "#f2efe8", roughness: 0.8 }, mask: { region: ["torso", "brazo*"] } },
  { op: "layer.add", material: "piel", name: "rayas", set: { color: "#1c2f5e", roughness: 0.8 }, mask: { and: [{ region: "torso" }, { stripes: { size: 0.05, axis: "z" } }] } },
  { op: "layer.add", material: "piel", name: "pantalon", set: { color: "#3a3f47", roughness: 0.85 }, mask: { region: ["cadera", "muslo*", "pierna*"] } },
  { op: "layer.add", material: "piel", name: "zapatos", set: { color: "#5a3a22", roughness: 0.5 }, mask: { region: "pie*" } },
  { op: "material.assign", target: "cuerpo", material: "piel" },
])

// ------------------------------------------------------------------ el esqueleto
const rig = await rigger("Esqueleto bípedo ajustado al muñeco", [
  { op: "rig.create", name: "esqueleto", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
])
const creado = rig.results[0]
console.log(`  ${creado.bones.length} huesos; brazos ${creado.arms}; ${creado.bound[0].verts} vértices vinculados`)
const piel = await call("ask", { what: "skin", object: "cuerpo" })
console.log(`  pesos repartidos: ${piel.shared}; articulación más exigida: ${piel.bend?.[0]?.bone} (${piel.bend?.[0]?.stretch} % al doblarla 60°)`)

await rigger("Prueba de pose: mano a la cadera, la otra al frente", [
  {
    op: "rig.pose", target: "esqueleto", reset: true, bones: {
      "antebrazo.l": { reach: [0.2, -0.06, 0.98], pole: [0.45, 0.15, 1.15] },
      "brazo.r": { aim: [-0.15, -1, -0.15] },
      "cabeza": { rotate: [0, 0, -20] },
    },
  },
])
await rigger("Pose guardada y vuelta al reposo", [
  { op: "rig.save", target: "esqueleto", name: "jarra" },
  { op: "rig.pose", target: "esqueleto", reset: true },
])

// ------------------------------------------------------------------ andar: dos poses y sus volteos
// Las piernas se posan por donde debe quedar el tobillo (reach, con la rodilla hacia delante) y los pies por hacia
// dónde apuntan; los brazos, por su dirección. La otra mitad del paso es la misma pose volteada.
await animador("Ciclo de andar (1 s): contacto y paso", [
  { op: "anim.create", target: "esqueleto", name: "andar", duration: 1, loop: true },
  // Contacto: el talón izquierdo toca delante y el pie derecho empuja detrás
  {
    op: "rig.pose", target: "esqueleto", reset: true, bones: {
      cadera: { move: [0, 0, -0.03] },
      pecho: { rotate: [0, 0, 6] },
      "pierna.l": { reach: [0.09, -0.19, 0.103], pole: [0.09, -0.8, 0.5] }, "pie.l": { aim: [0, -1, 0.3] },
      "pierna.r": { reach: [-0.09, 0.18, 0.118], pole: [-0.09, -0.8, 0.5] }, "pie.r": { aim: [0, -0.75, -0.6] },
      "brazo.l": { aim: [0.12, 0.4, -1] }, "antebrazo.l": { aim: [0.1, 0.25, -1] },
      "brazo.r": { aim: [-0.12, -0.35, -1] }, "antebrazo.r": { aim: [-0.1, -0.7, -1] },
    },
  },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0 },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.5, flip: true },
  // Paso: el pie izquierdo apoyado bajo el cuerpo y el derecho pasa con la rodilla arriba
  {
    op: "rig.pose", target: "esqueleto", reset: true, bones: {
      cadera: { move: [0, 0, -0.008] },
      "pierna.l": { reach: [0.09, 0.01, 0.08], pole: [0.09, -0.8, 0.5] }, "pie.l": { aim: [0, -1, -0.08] },
      "pierna.r": { reach: [-0.09, 0.03, 0.22], pole: [-0.09, -0.8, 0.6] }, "pie.r": { aim: [0, -0.8, -0.45] },
      "brazo.l": { aim: [0.12, 0.05, -1] }, "brazo.r": { aim: [-0.12, 0.05, -1] },
    },
  },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.25 },
  { op: "anim.key", target: "esqueleto", clip: "andar", time: 0.75, flip: true },
])
const pisa = await animador("Los pies no resbalan", [{ op: "anim.plant", target: "esqueleto", clip: "andar" }])
console.log(`  al pisar resbalaba ${pisa.results[0].slid} m y ahora ${pisa.results[0].slides} m; el suelo va a ${pisa.results[0].speed} m/s`)

// ------------------------------------------------------------------ saludo: la mano va de un punto a otro
await animador("Saludo (1,6 s)", [
  { op: "anim.create", target: "esqueleto", name: "saludo", duration: 1.6, loop: false },
  { op: "rig.pose", target: "esqueleto", reset: true, bones: { "brazo.l": { aim: [0.1, 0, -1] }, "brazo.r": { aim: [-0.1, 0, -1] } } },
  { op: "rig.save", target: "esqueleto", name: "brazos-abajo" },
  { op: "anim.key", target: "esqueleto", clip: "saludo", time: 0 },
  { op: "rig.pose", target: "esqueleto", bones: { "antebrazo.r": { reach: [-0.42, -0.12, 1.72], pole: [-0.6, 0.1, 1.2] }, "mano.r": { aim: [-0.25, 0, 1] }, cabeza: { rotate: [0, 8, 0] } } },
  { op: "anim.key", target: "esqueleto", clip: "saludo", time: 0.5 },
  { op: "rig.pose", target: "esqueleto", bones: { "mano.r": { rotate: [0, 35, 0] } } },
  { op: "anim.key", target: "esqueleto", clip: "saludo", time: 0.75 },
  { op: "rig.pose", target: "esqueleto", bones: { "mano.r": { rotate: [0, -60, 0] } } },
  { op: "anim.key", target: "esqueleto", clip: "saludo", time: 1 },
  { op: "anim.key", target: "esqueleto", clip: "saludo", time: 1.6, pose: "brazos-abajo" },
  { op: "anim.goto", target: "esqueleto", clip: "andar", time: 0 },
])

// ------------------------------------------------------------------ comprobarlo como lo haría una IA: en fotogramas y en números
const look = await call("look", { anim: { clip: "andar", frames: 8 }, view: "right", agent: "animador" })
if (look.ok !== false && look.png) {
  const dir = join(ROOT, "proyectos", "renders")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "muneco-andar.png"), Buffer.from(look.png, "base64"))
  console.log(`  hoja de fotogramas en proyectos/renders/muneco-andar.png; punto más bajo del muñeco en cada fotograma: ${look.info.lowest.join(", ")} m`)
}
await call("io", { action: "save", agent: "director" })
console.log("Guardado en proyectos/muñeco.kulture.json")
