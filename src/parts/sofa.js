// Sofá de asientos mullidos con brazos, patas y cojines
// seats: 1..5 plazas
// width: 0.6..1 ancho de cada plaza
// depth: 0.7..1.2
// height: 0.6..1.1 del respaldo
// arms: con brazos
// cushions: 0..6 cojines sueltos
// fabric: linen | velvet | leather | wool | cotton
// color: de la tela
// accent: color de los cojines
// legs: wood | walnut | brass | steel
const { seats = 3, width = 0.68, depth = 0.92, height = 0.82, arms = true, cushions = 2, fabric = "linen", color = "#8b8f86", accent = "#b5652f", legs = "walnut" } = args
const tela = material.create("tapizado", { preset: fabric, color }), otra = material.create("cojin-sofa", { preset: "velvet", color: accent }), pata = material.create(legs, { preset: legs }), W = seats * width, a = arms ? 0.16 : 0, z0 = 0.13, seat = 0.43
/** Una pieza mullida: una caja redondeada que se hincha por el centro. `blando`: 0 a 1, lo blandos que son los cantos. */
const soft = (name, size, at, mat, { puff = 0, blando = 0.5, ...more } = {}) => {
  const b = mesh.box(name, { size: size.map((v) => v + 2 * min(...size) * 0.055 * blando), at, material: mat, segments: size.map((v) => clamp(round(v / 0.16), 1, 6)), ...more })
  modifier.add(b, { type: "subdivision", levels: 3, crease: { edges: "sharp", amount: 0.62 - 0.5 * blando } })
  if (puff) modifier.add(b, { type: "lattice", points: [3, 3, 3], move: { "center-center-top": [0, 0, puff] } })
  object.set(b, { smooth: 70 })
  return b
}
/** Un cojín: gordo por el centro, con el borde fino y las puntas algo salidas. */
const cojin = (name, w, h, t, at, mat, rotate) => {
  const b = mesh.box(name, { size: [w, h, t], at, segments: [4, 4, 1], rotate, material: mat }), q = t * 0.42
  modifier.add(b, { type: "lattice", points: [3, 3, 2], move: { "left-top": [0, 0, -q], "right-top": [0, 0, -q], "x1-front-top": [0, 0, -q], "x1-back-top": [0, 0, -q], "left-bottom": [0, 0, q], "right-bottom": [0, 0, q], "x1-front-bottom": [0, 0, q], "x1-back-bottom": [0, 0, q], "x1-front": [0, 0.02, 0], "x1-back": [0, -0.02, 0], "left-y1": [0.02, 0, 0], "right-y1": [-0.02, 0, 0] } })
  modifier.add(b, { type: "subdivision", levels: 3 })
  object.set(b, { smooth: 80 })
  return b
}
for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) mesh.cylinder("pata", { radius: 0.014, radiusTop: 0.024, height: z0 + 0.01, segments: 24, at: [sx * (W / 2 + a - 0.07), sy * (depth / 2 - 0.08), z0 / 2], material: pata })
soft("base", [W + 0.02, depth - 0.04, seat - 0.15 - z0], [0, 0, (z0 + seat - 0.15) / 2], tela, { blando: 0.1 })
soft("respaldo", [W + 0.02, 0.2, height - z0 - 0.03], [0, depth / 2 - 0.11, (height - 0.03 + z0) / 2], tela, { blando: 0.35 })
if (arms) for (const s of [-1, 1]) soft("brazo", [a, depth, 0.62 - z0], [s * (W / 2 + a / 2), 0, (0.62 + z0) / 2], tela, { blando: 0.45 })
for (const i of range(seats)) {
  const x = -W / 2 + (i + 0.5) * width
  soft("asiento", [width - 0.004, depth - 0.24, 0.17], [x, -0.1, seat - 0.07], tela, { blando: 0.45, puff: 0.03 })
  soft("almohadón", [width - 0.004, height - seat, 0.17], [x, depth / 2 - 0.27, (height + seat) / 2 + 0.02], tela, { blando: 0.6, puff: 0.035, rotate: [81, 0, 0] })
}
for (const i of range(cushions)) {
  const s = i % 2 ? -1 : 1, k = floor(i / 2), x = s * (W / 2 - 0.22 - k * 0.34)
  cojin("cojín", 0.44, 0.44, 0.17, [x, 0.0 - k * 0.04, seat + 0.25], otra, [72, s * -6, s * -14])
}
