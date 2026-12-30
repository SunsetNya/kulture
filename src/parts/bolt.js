// Tornillo métrico con su rosca tallada, y su tuerca si se pide
// size: 2..64 métrica en milímetros: 8 es un M8
// length: 0.004..1 largo de la caña, en metros
// head: hex | socket | round hexagonal, Allen o de cúpula
// thread: 0..1 qué parte de la caña lleva rosca
// nut: con tuerca
// metal: steel | brass | iron | worn-steel | rusty-iron | chrome
const { size = 8, length: largo = 0.03, head = "hex", thread = 1, nut = false, metal = "steel" } = args
const m = material.create(metal, { preset: metal }), d = size / 1000, r = d / 2, paso = d * (size < 6 ? 0.18 : 0.155), h = d * (head === "socket" ? 1 : 0.65), s = d * 1.6
// La cabeza queda encima de z = 0 y la caña cuelga
if (head === "hex") {
  const c = mesh.cylinder("cabeza", { radius: s / 2 / cos(PI / 6), height: h, segments: 6, at: [0, 0, h / 2], material: m, smooth: 20 }), cono = mesh.lathe("cono", { profile: [[0, 0], [s / 2 * 0.97, 0], [s * 0.72, h * 0.13], [s * 0.72, h * 0.8], [s / 2 * 0.95, h], [0, h]], segments: 64 })
  mesh.boolean(c, { tool: cono, mode: "intersect" })
} else if (head === "socket") {
  const c = mesh.cylinder("cabeza", { radius: d * 0.75, height: h, segments: 64, at: [0, 0, h / 2], material: m }), hueco = mesh.cylinder("hueco", { radius: d * 0.46, height: h, segments: 6, at: [0, 0, h * 0.95] })
  mesh.bevel(c, { edges: { boundaryOf: "top" }, width: d * 0.06, segments: 3 })
  mesh.boolean(c, { tool: hueco, mode: "difference" })
} else {
  const c = mesh.lathe("cabeza", { profile: [[0, 0], [d * 0.95, 0], [d * 0.95, d * 0.06], ...range(9).map((i) => [d * 0.95 * cos(PI / 2 * i / 8), d * 0.06 + d * 0.5 * sin(PI / 2 * i / 8)])], segments: 64, material: m })
  const ranura = mesh.box("ranura", { size: [d * 2.2, d * 0.2, d * 0.5], at: [0, 0, d * 0.6] })
  mesh.boolean(c, { tool: ranura, mode: "difference" })
}
const L = largo * thread, liso = largo - L, fondo = r - paso * 0.6
// La rosca: la caña con la sección de un filete que da vueltas
const caña = (name, low, high, at) => {
  const seg = 32, vueltas = (high - low) / paso, filas = round(vueltas * 8), perfil = (u) => { const v = u - floor(u); return fondo + (r - fondo) * clamp(1.15 - abs(v - 0.5) * 2.5, 0, 1) }
  return mesh.loft(name, { sections: range(filas + 1).map((i) => { const z = i / 8 * paso, fin = min(1, min(filas - i, i + 40) / 8); return { outline: { points: range(seg).map((j) => { const a = TAU * j / seg, q = lerp(fondo * 0.9, perfil(z / paso - j / seg), fin); return [cos(a) * q, sin(a) * q] }) }, at: z } }), segments: seg, steps: 1, at, rotate: [180, 0, 0], material: m, smooth: 35 })
}
if (liso > 0.0001) mesh.cylinder("caña", { radius: r, height: liso + 0.0002, segments: 48, at: [0, 0, -liso / 2 + 0.0001], material: m })
if (L > paso) caña("rosca", 0, L, [0, 0, -liso + 0.0001])
if (nut) {
  const hn = d * 0.8, z = -largo * 0.72, t = mesh.shape("tuerca", { outline: { polygon: 6, radius: s / 2 / cos(PI / 6), holes: [{ circle: r * 0.98, segments: 48 }] }, depth: hn, bevel: d * 0.035, segments: 2, at: [0, 0, z], material: m })
}
