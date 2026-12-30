// Mesa: rectangular o redonda, de cuatro patas o de pie central
// top: rect | round forma de la tapa
// legs: four | pedestal
// width: 0.3..4
// depth: 0.3..2 de fondo; la redonda no lo usa
// height: 0.25..1.2
// thick: 0.012..0.1 grueso de la tapa
// wood: wood | pine | walnut | mahogany | old-wood
const { top = "rect", legs = "four", width = 1.6, depth = 0.9, height = 0.75, thick = 0.03, wood = "wood" } = args
const m = material.create(wood, { preset: wood }), round = top === "round", d = round ? width : depth, under = height - thick
const bar = (name, size, at) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: 0.003, segments: 2 }); return b }
const tapa = round ? mesh.cylinder("tapa", { radius: width / 2, height: thick, segments: 96, at: [0, 0, height - thick / 2], material: m }) : mesh.box("tapa", { size: [width, d, thick], at: [0, 0, height - thick / 2], material: m })
mesh.bevel(tapa, { width: min(0.008, thick * 0.3), segments: 3 })
if (legs === "four") {
  const t = clamp(width * 0.045, 0.035, 0.08), x = round ? width * 0.32 : width / 2 - t / 2 - 0.05, y = round ? width * 0.32 : d / 2 - t / 2 - 0.05
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const pata = mesh.box("pata", { size: [t, t, under], at: [sx * x, sy * y, under / 2], material: m })
    modifier.add(pata, { type: "lattice", points: [2, 2, 3], scale: { z0: [0.6, 0.6, 1], z1: [0.85, 0.85, 1] } })
    modifier.add(pata, { type: "bevel", width: 0.004, segments: 2 })
  }
  const h = min(0.09, under * 0.18)
  for (const s of [-1, 1]) {
    bar("faldón", [2 * x - t + 0.002, 0.02, h], [0, s * (y + t / 2 - 0.018), under - h / 2])
    bar("faldón", [0.02, 2 * y - t + 0.002, h], [s * (x + t / 2 - 0.018), 0, under - h / 2])
  }
} else {
  const r = clamp(width * 0.06, 0.035, 0.09), base = round ? width * 0.3 : min(width, d) * 0.36
  mesh.lathe("pie", { profile: [[0, 0], [base, 0], [base, 0.014], ...curve([[base * 0.95, 0.026], [base * 0.5, 0.05], [r * 1.35, 0.09], [r * 0.95, 0.15]], 6), [r * 1.2, 0.158], [r * 1.2, 0.172], ...curve([[r * 0.95, 0.18], [r * 1.3, under * 0.42], [r * 0.95, under * 0.72], [r * 0.8, under * 0.86]], 8), [r * 1.1, under * 0.88], [r * 1.1, under * 0.905], ...curve([[r * 0.85, under * 0.915], [r * 1.1, under - 0.035], [r * 2.4, under - 0.014]], 5), [r * 2.4, under], [0, under]], segments: 64, material: m })
}
