// Silla de madera: patas de atrás inclinadas, respaldo de listones y travesaños
// height: 0.65..1.3 hasta arriba del respaldo
// seat: 0.3..0.75 altura del asiento
// width: 0.3..0.7
// depth: 0.3..0.7
// slats: 1..8 listones del respaldo
// arms: con reposabrazos
// cushion: color del cojín, como "#7a2e2e"; vacío, sin él
// wood: wood | pine | walnut | mahogany | old-wood
const { height = 0.88, seat = 0.45, width = 0.43, depth = 0.43, slats = 3, arms = false, cushion = "", wood = "wood" } = args
check(height > seat + 0.18, "el respaldo no cabe: sube height o baja seat")
const m = material.create(wood, { preset: wood }), x = width / 2 - 0.02, y = depth / 2 - 0.02, lean = 0.09 * (height - seat) / 0.45
const bar = (name, size, at, more = {}) => { const b = mesh.box(name, { size, at, material: m, ...more }); mesh.bevel(b, { width: min(...size) * 0.12, segments: 2 }); return b }
const back = (z) => y + (z > seat ? lean * (z - seat) / (height - seat) : 0.05 * (1 - z / seat))
for (const s of [-1, 1]) {
  bar("pata", [0.034, 0.034, seat - 0.02], [s * x, -y, (seat - 0.02) / 2])
  const largo = mesh.sweep("larguero", { profile: { rect: [0.034, 0.03], radius: 0.005 }, path: range(9).map((i) => { const z = height * i / 8; return [s * x, back(z), z] }), up: [1, 0, 0], material: m })
  bar("travesaño", [0.016, depth - 0.05, 0.028], [s * x, 0.005, seat * 0.38])
  if (arms) {
    bar("brazo", [0.045, depth + 0.02, 0.024], [s * (x + 0.012), back(seat + 0.21) - depth / 2 + 0.01, seat + 0.21])
    bar("montante", [0.026, 0.026, 0.22], [s * (x + 0.012), -y + 0.04, seat + 0.1])
  }
}
for (const [a, q] of [[-y, 0.5], [y, 0.38]]) bar("travesaño", [width - 0.06, 0.016, 0.028], [0, a, seat * q])
for (const a of [-y, y]) bar("faldón", [width - 0.07, 0.018, 0.055], [0, a, seat - 0.05])
for (const s of [-1, 1]) bar("faldón", [0.018, depth - 0.07, 0.055], [s * x, 0, seat - 0.05])
const tabla = mesh.box("asiento", { size: [width + 0.01, depth + 0.02, 0.022], at: [0, -0.012, seat - 0.011], material: m })
mesh.bevel(tabla, { width: 0.006, segments: 3 })
const first = seat + 0.12, last = height - 0.04
for (const i of range(slats)) {
  const z = slats === 1 ? last : lerp(first, last, i / (slats - 1)), h = min(0.06, (last - first) / max(1, slats) * 0.6 + 0.02), hueco = back(z)
  const liston = mesh.sweep("listón", { profile: { rect: [0.014, h], radius: 0.005 }, path: [[-x, hueco, z], [0, hueco + 0.022, z], [x, hueco, z]], curve: 6, material: m })
}
if (cushion) {
  const tela = material.create("cojin", { preset: "linen", color: cushion }), c = mesh.box("cojín", { size: [width - 0.03, depth - 0.03, 0.04], at: [0, -0.012, seat + 0.02], material: tela })
  modifier.add(c, { type: "lattice", points: [3, 3, 2], move: { "top-center": [0, 0, 0.018] } })
  modifier.add(c, { type: "bevel", width: 0.014, segments: 4 })
}
