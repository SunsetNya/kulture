// Cama con su cabecero, colchón, almohadas y edredón
// width: 0.8..2.2
// length: 1.6..2.3
// headboard: 0.5..1.6 altura del cabecero
// style: panel | upholstered | slats
// wood: wood | pine | walnut | mahogany | old-wood
// color: del edredón
// accent: del tapizado y la manta
const { width = 1.5, length: largo = 2, headboard = 1.05, style = "panel", wood = "wood", color = "#ece7dc", accent = "#6f7f86" } = args
const m = material.create(wood, { preset: wood }), sabana = material.create("sabana", { preset: "cotton", color: "#f6f4ef" }), funda = material.create("edredon", { preset: "linen", color }), tapiz = material.create("tapiz", { preset: "wool", color: accent })
const box = (name, size, at, w = 0.005) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: w, segments: 2 }); return b }
/** Una pieza mullida: una caja redondeada que se hincha por el centro. `blando`: 0 a 1, lo blandos que son los cantos. */
const soft = (name, size, at, mat, { puff = 0, blando = 0.5, ...more } = {}) => {
  const b = mesh.box(name, { size: size.map((v) => v + 2 * min(...size) * 0.055 * blando), at, material: mat, segments: size.map((v) => clamp(round(v / 0.16), 1, 6)), ...more })
  modifier.add(b, { type: "subdivision", levels: 3, crease: { edges: "sharp", amount: 0.62 - 0.5 * blando } })
  if (puff) modifier.add(b, { type: "lattice", points: [3, 3, 3], move: { "center-center-top": [0, 0, puff] } })
  object.set(b, { smooth: 70 })
  return b
}
/** Una almohada: gorda por el centro, con el borde fino y las puntas algo salidas. */
const almohada = (name, w, h, t, at, mat, rotate) => {
  const b = mesh.box(name, { size: [w, h, t], at, segments: [4, 4, 1], rotate, material: mat }), q = t * 0.42
  modifier.add(b, { type: "lattice", points: [3, 3, 2], move: { "left-top": [0, 0, -q], "right-top": [0, 0, -q], "x1-front-top": [0, 0, -q], "x1-back-top": [0, 0, -q], "left-bottom": [0, 0, q], "right-bottom": [0, 0, q], "x1-front-bottom": [0, 0, q], "x1-back-bottom": [0, 0, q], "x1-front": [0, 0.02, 0], "x1-back": [0, -0.02, 0], "left-y1": [0.02, 0, 0], "right-y1": [-0.02, 0, 0] } })
  modifier.add(b, { type: "subdivision", levels: 3 })
  object.set(b, { smooth: 80 })
  return b
}
// La cabeza, hacia +Y
const W = width + 0.08, y0 = -largo / 2 - 0.03, y1 = largo / 2 + 0.03
for (const s of [-1, 1]) { box("larguero", [0.028, y1 - y0 - 0.004, 0.17], [s * (W / 2 - 0.018), (y0 + y1) / 2 + 0.002, 0.225]); box("pata", [0.06, 0.06, 0.31], [s * (W / 2 - 0.03), y0 + 0.03, 0.155]) }
box("piecero", [W - 0.12, 0.028, 0.17], [0, y0 + 0.03, 0.225])
if (style === "upholstered") {
  const n = round(W / 0.25)
  for (const i of range(n)) soft("panel", [W / n - 0.002, headboard - 0.12, 0.09], [-W / 2 + (i + 0.5) * W / n, y1 + 0.03, 0.12 + (headboard - 0.12) / 2], tapiz, { blando: 0.4, puff: 0.012, rotate: [90, 0, 0] })
} else {
  for (const s of [-1, 1]) box("montante", [0.06, 0.06, headboard], [s * (W / 2 - 0.03), y1 + 0.02, headboard / 2])
  box("copete", [W + 0.03, 0.075, 0.05], [0, y1 + 0.02, headboard + 0.022], 0.012)
  if (style === "slats") { box("travesaño", [W - 0.12, 0.034, 0.07], [0, y1 + 0.02, 0.42]); const n = round(W / 0.12); for (const i of range(1, n)) box("listón", [0.045, 0.018, headboard - 0.45], [-W / 2 + i * W / n, y1 + 0.02, 0.45 + (headboard - 0.45) / 2], 0.003) }
  else { const p = box("tablero", [W - 0.12, 0.028, headboard - 0.25], [0, y1 + 0.02, 0.25 + (headboard - 0.25) / 2]); for (const i of range(3)) { const w = (W - 0.12) / 3; mesh.imprint(p, { outline: { rect: [w - 0.09, headboard - 0.42] }, at: [(i - 1) * w, y1, 0.27 + (headboard - 0.25) / 2], facing: "front", depth: -0.008, tag: "plafon" }) } }
}
soft("colchón", [width, largo, 0.22], [0, 0, 0.4], sabana, { blando: 0.3 })
const top = 0.51, n = width > 1.2 ? 2 : 1
for (const i of range(n)) almohada("almohada", min(0.74, width / n - 0.04), 0.48, 0.23, [(i - (n - 1) / 2) * width / n, largo / 2 - 0.27, top + 0.085], sabana, [9, 0, 0])
// El edredón cae por los lados y por los pies, con el embozo doblado
const q = largo * 0.7, e = mesh.box("edredón", { size: [width + 0.09, q, 0.3], at: [0, -largo / 2 + q / 2 - 0.045, 0.42], segments: [24, 28, 8], material: funda })
// La manta de los pies: una franja del edredón, algo más gruesa
material.assign(e, { material: tapiz, faces: { where: "c.y > " + (-q / 2 + 0.14) + " && c.y < " + (-q / 2 + 0.6) } })
modifier.add(e, { type: "displace", mask: { noise: { size: 0.4, octaves: 3 } }, height: 0.05, mid: 0.4, detail: 0.02 })
modifier.add(e, { type: "smooth", iterations: 8 })
modifier.add(e, { type: "extrude", faces: { where: "c.y > " + (-q / 2 + 0.165) + " && c.y < " + (-q / 2 + 0.575) }, distance: 0.009, tag: "manta", material: tapiz })
object.set(e, { smooth: 80 })
soft("embozo", [width + 0.1, 0.26, 0.05], [0, -largo / 2 + q - 0.12, top + 0.08], sabana, { blando: 0.7 })
