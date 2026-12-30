// Mueble con cajones y puertas: cómoda, mesilla, aparador, módulo de cocina
// width: 0.3..4
// height: 0.3..2.4
// depth: 0.25..0.8
// columns: 1..8
// drawers: 0..8 cajones de cada columna, arriba
// doors: con puertas debajo de los cajones (o solo puertas, sin cajones)
// open: 0..1 cuánto están abiertos los cajones de la primera columna
// legs: 0..0.3 altura de las patas
// finish: wood | walnut | mahogany | pine | painted-metal | plastic madera, o pintado del color de `color`
// color: del mueble pintado
// metal: brass | steel | iron tiradores
const { width = 1.2, height = 0.8, depth = 0.45, columns = 2, drawers = 2, doors = true, open = 0, legs = 0.1, finish = "wood", color = "#e9e4d8", metal = "brass" } = args
const painted = finish === "painted-metal" || finish === "plastic", m = material.create(painted ? "lacado" : finish, painted ? { color, roughness: 0.35, coat: 0.3 } : { preset: finish }), tira = material.create(metal, { preset: metal })
const box = (name, size, at, w = 0.002) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: min(w, min(...size) * 0.15), segments: 2 }); return b }
const t = 0.018, z0 = legs, h = height - legs, inner = (width - 2 * t) / columns
box("tapa", [width + 0.02, depth + 0.02, 0.024], [0, 0, height - 0.012], 0.004)
for (const s of [-1, 1]) box("costado", [t, depth, h - 0.024], [s * (width / 2 - t / 2), 0, z0 + (h - 0.024) / 2])
box("fondo", [width - 2 * t, depth - 0.004, t], [0, 0, z0 + t / 2])
mesh.box("trasera", { size: [width - 2 * t, 0.006, h - 0.03], at: [0, depth / 2 - 0.006, z0 + h / 2 - 0.01], material: m })
for (const i of range(1, columns)) box("división", [t, depth - 0.03, h - 0.04], [-width / 2 + t + i * inner, 0, z0 + h / 2 - 0.008])
if (legs > 0.015) for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) mesh.cylinder("pata", { radius: 0.013, radiusTop: 0.022, height: legs + 0.002, segments: 24, at: [sx * (width / 2 - 0.06), sy * (depth / 2 - 0.06), legs / 2], material: m })
const gap = 0.003, top = height - 0.024 - gap, low = z0 + gap, room = top - low, band = drawers ? (doors ? min(0.2, room * 0.5 / drawers) : room / drawers) : 0
const pomo = (x, y, z) => mesh.lathe("pomo", { profile: [[0, 0], [0.005, 0], [0.005, 0.012], [0.013, 0.019], [0.012, 0.027], [0, 0.029]], segments: 32, at: [x, y, z], rotate: [90, 0, 0], material: tira })
for (const c of range(columns)) {
  const x = -width / 2 + t + (c + 0.5) * inner, w = inner + (columns > 1 ? t / columns : t) - gap * 2, out = c === 0 ? open * depth * 0.6 : 0
  for (const i of range(drawers)) group("cajón", { at: [x, -out, top - band * (i + 0.5)] }, () => {
    const f = box("frente", [w, 0.02, band - gap], [0, -depth / 2 - 0.01, 0], 0.003)
    if (band > 0.085) mesh.imprint(f, { outline: { rect: [w - 0.05, band - gap - 0.05], radius: 0.002 }, depth: -0.004, tag: "panel" })
    const iw = inner - t - 0.012, ih = max(band * 0.4, band - 0.05)
    for (const s of [-1, 1]) mesh.box("lado", { size: [0.01, depth - 0.05, ih], at: [s * (iw / 2 - 0.005), -0.01, 0], material: m })
    mesh.box("trasera", { size: [iw - 0.02, 0.01, ih], at: [0, depth / 2 - 0.045, 0], material: m })
    mesh.box("fondo", { size: [iw - 0.018, depth - 0.05, 0.006], at: [0, -0.012, -ih / 2 + 0.003], material: m })
    for (const px of (w > 0.55 ? [-w / 4, w / 4] : [0])) pomo(px, -depth / 2 - 0.02, 0)
  })
  const rest = room - band * drawers
  if (doors && rest > 0.12) {
    const n = w > 0.62 ? 2 : 1, dw = w / n
    for (const i of range(n)) {
      const f = box("puerta", [dw - gap / n, 0.02, rest - gap], [x - w / 2 + dw * (i + 0.5), -depth / 2 - 0.01, low + rest / 2], 0.003)
      mesh.imprint(f, { outline: { rect: [dw - 0.1, rest - 0.1], radius: 0.002 }, depth: -0.006, tag: "panel" })
      pomo(x - w / 2 + dw * (i + 0.5) + (n === 2 ? (i ? -1 : 1) : c % 2 ? -1 : 1) * (dw / 2 - 0.035), -depth / 2 - 0.02, low + rest * 0.72)
    }
  }
}
