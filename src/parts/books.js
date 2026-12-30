// Fila de libros de pie, cada uno de su tamaño y su color, con el último recostado
// length: 0.05..4 metros de fila
// height: 0.1..0.45 el más alto
// lean: el último, recostado
// seed: otra tanda distinta
// colors: lista de colores de las tapas
const { length = 0.6, height = 0.24, lean = true, seed: s = 1, colors = ["#7a2e2a", "#24364f", "#c9a24a", "#2f4f3f", "#d9cfb8", "#3b3330", "#8a4b2d", "#5d6b7a"] } = args
seed(s)
const tapas = material.create("tapas", { preset: "linen", color: "#8a7a66", pieces: { by: "object", colors, vary: 0.1 } }), papel = material.create("papel", { color: "#efe7d3", roughness: 0.9 })
const hojas = []
const libro = (at, w, h, d, turn = 0) => group("libro", { at, rotate: [0, turn, 0] }, () => {
  // La tapa, vista desde arriba: una U con el lomo delante
  const t = 0.0022, u = [[0, 0], [w, 0], [w, d], [w - t, d], [w - t, t * 1.6], [t, t * 1.6], [t, d], [0, d]]
  mesh.shape("tapa", { outline: u, depth: h, bevel: 0.0007, segments: 2, at: [0, 0, h / 2], material: tapas })
  mesh.box("hojas", { size: [w - 2 * t, d - 0.007, h - 0.007], at: [w / 2, d / 2 - 0.0005, h / 2], material: papel })
})
let x = 0
const a = rad(lean && length > 0.2 ? random(7, 12) : 0)
while (true) {
  const w = random(0.014, 0.045), h = height * random(0.72, 1), d = h * random(0.66, 0.74), room = length - x
  if (a && x && room < 0.1 + h * sin(a) + w) {
    // El recostado apoya su canto de arriba en el de al lado, y no asienta más que por uno de abajo
    if (room > h * sin(a) + w * cos(a)) libro([x + h * sin(a) + 0.0005, 0, 0], w, h, d, -deg(a))
    break
  }
  if (w > room) break
  libro([x, random(0, 0.006), 0], w, h, d)
  x += w + 0.0006
}
return { libros: find("libro*").length }
