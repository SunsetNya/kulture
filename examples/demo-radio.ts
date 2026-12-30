// Tres IAs hacen una radio de mesa a la vez: una la talla, otra le pone los materiales y otra la ilumina y la fotografía.
// Cada paso es un guion corto. Con el visor abierto:  npm run demo:radio

import { call, ensureServer, BASE } from "../src/client.ts"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const PAUSE = Number(process.env.KULTURE_DEMO_PAUSE ?? 900)

function agente(name: string) {
  return async (label: string, script: string) => {
    const r = await call("do", { agent: name, label, script })
    if (!r.ok) {
      console.error(`✖ ${name} · ${label}:`, JSON.stringify(r.error, null, 1))
      throw new Error(r.error.message)
    }
    console.log(`✔ ${name} · ${label} (${r.ms} ms)${r.warnings ? " ⚠ " + r.warnings.join(" | ") : ""}`)
    await sleep(PAUSE)
    return r
  }
}

await ensureServer()
await call("io", { action: "new", name: "radio-de-mesa", agent: "Carpintero", force: true })
console.log(`Visor: ${BASE.replace("127.0.0.1", "localhost")}/`)
await sleep(800)

const carpintero = agente("Carpintero"), pintor = agente("Pintor"), fotografo = agente("Fotógrafo")

// Medidas en metros: caja de 32 × 13 × 19 cm sobre cuatro patas de 1 cm. El frente mira a -Y.
await Promise.all([
  // ---------------------------------------------------------------- la forma
  (async () => {
    await carpintero("Tallar la caja", `
      mesh.shape('caja', { outline: { rect: [0.32, 0.19], radius: 0.046 }, depth: 0.13, bevel: 0.012, segments: 6, rotate: [90, 0, 0], at: [0, 0, 0.105] })
      for (const [i, [x, y]] of [[-0.115, -0.042], [0.115, -0.042], [-0.115, 0.042], [0.115, 0.042]].entries())
        mesh.cylinder('pata.' + (i + 1), { radius: 0.012, height: 0.011, segments: 40, at: [x, y, 0.0055], parent: 'caja' })`)
    await carpintero("Vaciar el altavoz y el dial", `
      const redondo = mesh.cylinder('hueco altavoz', { radius: 0.0665, height: 0.03, segments: 96, at: [-0.071, -0.0615, 0.105], rotate: [90, 0, 0] })
      const ventana = mesh.shape('hueco dial', { outline: { rect: [0.126, 0.07], radius: 0.017 }, depth: 0.03, at: [0.081, -0.0615, 0.139], rotate: [90, 0, 0] })
      modifier.add('caja', { type: 'boolean', tool: [redondo, ventana], mode: 'difference' })`)
    await carpintero("Tornear el aro y poner la rejilla", `
      mesh.lathe('aro', { profile: [[0.0655, -0.006], [0.0655, 0.0022], [0.0672, 0.0042], [0.0702, 0.0042], [0.0718, 0.0024], [0.0718, -0.006], [0.0655, -0.006]], segments: 128, at: [-0.071, -0.0655, 0.105], rotate: [90, 0, 0], parent: 'caja' })
      mesh.lathe('rejilla', { profile: [[0, 0.0032], [0.03, 0.0027], [0.05, 0.0016], [0.067, 0]], caps: false, segments: 96, at: [-0.071, -0.0615, 0.105], rotate: [90, 0, 0], parent: 'caja' })`)
    await carpintero("Montar el dial", `
      const marco = mesh.shape('dial', { outline: { rect: [0.137, 0.081], radius: 0.022, holes: [{ rect: [0.123, 0.067], radius: 0.015 }] }, depth: 0.011, bevel: 0.0024, segments: 5, at: [0.081, -0.0665, 0.139], rotate: [90, 0, 0], parent: 'caja' })
      mesh.shape('esfera', { outline: { rect: [0.126, 0.07], radius: 0.016 }, depth: 0.002, at: [0.081, -0.057, 0.139], rotate: [90, 0, 0], parent: marco })
      // Los números y las rayas, en arco alrededor del eje de la aguja
      const eje = [0.081, 0.113], R = 0.04
      for (const [i, n] of [88, 92, 96, 100, 104, 108].entries()) {
        const a = rad(150 - i * 24)
        mesh.text('número ' + n, { text: String(n), size: 0.0062, depth: 0.0004, font: 'arial', at: [eje[0] + (R + 0.0085) * cos(a), -0.0583, eje[1] + (R + 0.0085) * sin(a)], rotate: [90, 0, 0], parent: 'esfera' })
      }
      for (let i = 0; i <= 30; i++) {
        const g = 150 - i * 4, a = rad(g), largo = i % 6 ? 0.0028 : 0.0058
        mesh.box('raya', { size: [largo, 0.0004, 0.0005], at: [eje[0] + (R - largo / 2) * cos(a), -0.0583, eje[1] + (R - largo / 2) * sin(a)], rotate: [0, -g, 0], parent: 'esfera' })
      }`)
    await carpintero("Aguja y mandos", `
      mesh.sweep('aguja', { profile: { rect: [0.0011, 0.0006] }, path: [[0, 0, 0], [0.0195, 0, 0.0395]], up: [0, 1, 0], at: [0.081, -0.0597, 0.113], parent: 'dial' })
      mesh.cylinder('eje', { radius: 0.0062, height: 0.004, segments: 48, at: [0.081, -0.0597, 0.113], rotate: [90, 0, 0], parent: 'dial' })
      for (const [i, x] of [0.048, 0.114].entries()) {
        const mando = mesh.shape('mando ' + (i + 1), { outline: { star: 60, radius: 0.0202, inner: 0.0194 }, depth: 0.017, bevel: 0.0009, segments: 2, at: [x, -0.0735, 0.062], rotate: [90, 0, 0], parent: 'caja' })
        mesh.lathe('tapa ' + (i + 1), { profile: [[0, 0.0026], [0.0148, 0.0026], [0.0166, 0.0016], [0.017, 0]], segments: 96, at: [x, -0.0818, 0.062], rotate: [90, 0, 0], parent: mando })
      }`)
    await carpintero("Añadir el asa", `
      mesh.sweep('asa', { profile: { rect: [0.0075, 0.026], radius: 0.003 }, up: [0, 1, 0], curve: 14, at: [0, 0, 0],
        path: [[-0.1648, 0, 0.142], [-0.1652, 0, 0.19], [-0.153, 0, 0.234], [-0.112, 0, 0.261], [-0.05, 0, 0.268], [0.05, 0, 0.268], [0.112, 0, 0.261], [0.153, 0, 0.234], [0.1652, 0, 0.19], [0.1648, 0, 0.142]] })
      for (const s of [-1, 1]) mesh.lathe('perno ' + (s < 0 ? 1 : 2), { profile: [[0, 0.0046], [0.0075, 0.004], [0.0092, 0.0022], [0.0092, -0.006]], segments: 64, at: [s * 0.169, 0, 0.152], rotate: [0, s * 90, 0], parent: 'asa' })`)
  })(),

  // ---------------------------------------------------------------- los materiales
  (async () => {
    await sleep(PAUSE * 1.6)
    await pintor("Crear los materiales", `
      material.create('nogal', { preset: 'walnut', color: '#6b3d24', wear: 0.2 })
      material.create('latón', { preset: 'brass' })
      material.create('tela', { preset: 'canvas', color: '#b99b74', scale: 2.4 })
      material.create('esmalte', { color: '#ecd6a6', roughness: 0.42, emissive: '#ffc877', emissiveStrength: 0.22 })
      material.create('tinta', { color: '#2b211c', roughness: 0.6 })
      material.create('aguja roja', { color: '#c2231c', roughness: 0.35 })
      material.create('goma', { preset: 'rubber' })`)
    await pintor("Barnizar la caja", `
      material.assign('caja', { material: 'nogal' })
      material.update('nogal', { coat: 0.35, coatRoughness: 0.22 })`)
    while (!(await call("ask", { what: "scene" })).objects.some((o: any) => o.id === "mando-2")) await sleep(200)
    await pintor("Dorar los metales", `
      for (const id of [find('aro'), find('dial'), find('eje'), find('mando*'), find('tapa*')].flat()) material.assign(id, { material: 'latón' })
      for (const id of find('pata*')) material.assign(id, { material: 'goma' })`)
    await pintor("Tela, esfera y números", `
      material.assign('rejilla', { material: 'tela' })
      material.assign('esfera', { material: 'esmalte' })
      material.assign('aguja', { material: 'aguja roja' })
      for (const id of [find('número*'), find('raya*')].flat()) material.assign(id, { material: 'tinta' })`)
  })(),
])
await pintor("Barnizar el asa", `
  material.assign('asa', { material: 'nogal' })
  for (const id of find('perno*')) material.assign(id, { material: 'latón' })`)

// ------------------------------------------------------------------ la foto
await fotografo("Montar el estudio", `scene.studio({ backdrop: '#4a3a30', rig: 'dramatic', azimuth: 24, elevation: 13, lens: 85 })`)
await call("look", { agent: "Fotógrafo", view: "camera" })
await fotografo("Subir la luz de relleno", `scene.studio({ backdrop: '#54443a', rig: 'soft', azimuth: 26, elevation: 12, lens: 90 })`)
console.log("Terminado. Para la imagen final: render {}")
