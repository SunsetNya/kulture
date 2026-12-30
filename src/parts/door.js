// Puerta de casa con su marco, sus paneles y sus manillas; se abre
// width: 0.5..1.4 de la hoja
// height: 1.6..3
// wall: 0.05..0.6 grueso del muro
// panels: 0 | 1 | 2 | 4 | 6
// open: 0..170 grados que está abierta, hacia quien la mira
// hand: left | right lado de las bisagras
// finish: painted | wood | walnut | mahogany | pine
// color: si es pintada
// metal: brass | steel | iron manillas y bisagras
const { width = 0.82, height = 2.05, wall = 0.12, panels = 4, open = 0, hand = "left", finish = "painted", color = "#e8e4da", metal = "brass" } = args
const m = finish === "painted" ? material.create("esmalte", { color, roughness: 0.3, coat: 0.4, coatRoughness: 0.2 }) : material.create(finish, { preset: finish }), hierro = material.create(metal, { preset: metal })
const box = (name, size, at, w = 0.003) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: w, segments: 2 }); return b }
const j = 0.035, W = width + 0.006, H = height + 0.004, s = hand === "left" ? -1 : 1
for (const x of [-1, 1]) box("jamba", [j, wall, H + j], [x * (W + j) / 2, 0, (H + j) / 2])
box("dintel", [W + 0.002, wall, j], [0, 0, H + j / 2])
// El tope en el que cierra la hoja, y el tapajuntas a los dos lados
const front = -wall / 2 + 0.044
for (const x of [-1, 1]) mesh.box("tope", { size: [0.014, 0.03, H], at: [x * (W / 2 - 0.007), front + 0.016, H / 2], material: m })
mesh.box("tope", { size: [W - 0.028, 0.03, 0.014], at: [0, front + 0.016, H - 0.007], material: m })
for (const y of [-1, 1]) {
  const c = mesh.sweep("tapajuntas", { profile: [[0, 0], [0.07, 0], [0.07, 0.01], [0.055, 0.017], [0.015, 0.014], [0, 0.008]], path: [[-W / 2 - 0.006, 0, 0], [-W / 2 - 0.006, 0, H + 0.006], [W / 2 + 0.006, 0, H + 0.006], [W / 2 + 0.006, 0, 0]], up: [0, -1, 0], material: m })
  if (y > 0) object.transform(c, { rotate: [0, 0, 180] })
  object.transform(c, { move: [0, y * wall / 2, 0] })
}
const layout = { 0: [], 1: [[0.5, 0.5, 1, 1]], 2: [[0.5, 0.28, 1, 0.4], [0.5, 0.75, 1, 0.46]], 4: [[0.26, 0.25, 0.42, 0.36], [0.74, 0.25, 0.42, 0.36], [0.26, 0.73, 0.42, 0.48], [0.74, 0.73, 0.42, 0.48]], 6: [[0.26, 0.21, 0.42, 0.29], [0.74, 0.21, 0.42, 0.29], [0.26, 0.58, 0.42, 0.36], [0.74, 0.58, 0.42, 0.36], [0.26, 0.9, 0.42, 0.14], [0.74, 0.9, 0.42, 0.14]] }[panels]
const thick = 0.04, bx = s * width / 2
group("hoja", { at: [bx, front - thick, 0.004], rotate: [0, 0, s < 0 ? -open : open] }, () => {
  const cx = -bx, h = height - 0.008
  const hoja = mesh.box("tablero", { size: [width - 0.004, thick, h], at: [cx, thick / 2, h / 2], material: m }), iw = width - 0.2, ih = h - 0.3
  mesh.bevel(hoja, { width: 0.002, segments: 2 })
  for (const y of [0, thick]) for (const [u, v, w, k] of layout) {
    const at = [cx - iw / 2 + u * iw, y, 0.18 + v * ih], size = [w * iw + (w === 1 ? 0 : 0.02), k * ih]
    // El plafón: una moldura hundida y el centro que vuelve a salir
    mesh.imprint(hoja, { outline: { rect: size }, at, facing: y ? "back" : "front", depth: -0.009, tag: "plafon" })
    mesh.imprint(hoja, { outline: { rect: size.map((q) => q - 0.07) }, at: at + [0, y ? -0.009 : 0.009, 0], facing: y ? "back" : "front", depth: 0.006, tag: "centro" })
  }
  const hx = cx - s * (width / 2 - 0.06)
  for (const y of [-1, 1]) {
    const base = y < 0 ? 0 : thick
    mesh.cylinder("roseta", { radius: 0.025, height: 0.008, segments: 48, at: [hx, base + y * 0.004, 1.02], rotate: [90, 0, 0], material: hierro })
    mesh.tube("manilla", { path: [[hx, base, 1.02], [hx, base + y * 0.045, 1.02], [hx + s * 0.02, base + y * 0.052, 1.02], [hx + s * 0.125, base + y * 0.05, 1.018]], bend: 0.012, radius: 0.0085, segments: 20, material: hierro })
  }
  for (const z of [0.22, h / 2, h - 0.2]) mesh.cylinder("bisagra", { radius: 0.0065, height: 0.09, segments: 20, at: [s * 0.004, -0.004, z], material: hierro })
})
