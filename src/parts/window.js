// Ventana con su marco, sus cristales, alféizar y cruceta; se abre
// width: 0.3..4
// height: 0.3..3
// wall: 0.05..0.6 grueso del muro
// sashes: 1..4 hojas
// cols: 1..6 cristales a lo ancho de cada hoja
// rows: 1..8 cristales a lo alto
// open: 0..100 grados que está abierta la primera hoja, hacia dentro
// sill: con alféizar
// finish: painted | wood | walnut | pine
// color: si es pintada
const { width = 1.2, height = 1.2, wall = 0.2, sashes = 2, cols = 1, rows = 2, open = 0, sill = true, finish = "painted", color = "#f1efe8" } = args
const m = finish === "painted" ? material.create("esmalte", { color, roughness: 0.3, coat: 0.4, coatRoughness: 0.2 }) : material.create(finish, { preset: finish }), vidrio = material.create("cristal", { preset: "glass" }), hierro = material.create("steel", { preset: "steel" })
const box = (name, size, at, w = 0.002) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: min(w, min(...size) * 0.1), segments: 2 }); return b }
// De frente (−Y) se ve desde dentro de la habitación
const f = 0.045, D = 0.07, y0 = -wall / 2 + 0.05
for (const x of [-1, 1]) box("marco", [f, D, height], [x * (width - f) / 2, y0, height / 2])
for (const z of [f / 2, height - f / 2]) box("marco", [width - 2 * f + 0.001, D, f], [0, y0, z])
const W = (width - 2 * f) / sashes, H = height - 2 * f, b = 0.05, t = 0.045
for (const i of range(sashes)) {
  // Las bisagras, en el borde de fuera
  const right = i >= sashes / 2 && sashes > 1, s = right ? 1 : -1, x = -width / 2 + f + (i + (right ? 1 : 0)) * W
  group("hoja", { at: [x, y0 - 0.02, f], rotate: [0, 0, i === 0 ? -open : 0] }, () => {
    const c = -s * W / 2, w = W - 0.004, h = H - 0.004
    for (const e of [-1, 1]) box("montante", [b, t, h], [c + e * (w - b) / 2, 0, H / 2])
    for (const e of [-1, 1]) box("travesaño", [w - 2 * b + 0.001, t, b], [c, 0, H / 2 + e * (h - b) / 2])
    for (const k of range(1, cols)) box("cruceta", [0.02, 0.028, h - 2 * b], [c - (w - 2 * b) / 2 + k * (w - 2 * b) / cols, 0, H / 2])
    for (const k of range(1, rows)) box("cruceta", [w - 2 * b, 0.026, 0.02], [c, 0, b + 0.002 + k * (h - 2 * b) / rows])
    mesh.box("vidrio", { size: [w - 2 * b + 0.012, 0.005, h - 2 * b + 0.012], at: [c, 0.004, H / 2], material: vidrio })
    if (i === 0 && sashes > 0) mesh.tube("tirador", { path: [[c - s * (w / 2 - 0.025), -t / 2, H / 2], [c - s * (w / 2 - 0.025), -t / 2 - 0.035, H / 2], [c - s * (w / 2 - 0.025), -t / 2 - 0.038, H / 2 - 0.1]], bend: 0.012, radius: 0.007, segments: 16, material: hierro })
  })
}
if (sill) box("alféizar", [width + 0.1, 0.17, 0.03], [0, -wall / 2 - 0.045 + 0.02, -0.014], 0.006)
