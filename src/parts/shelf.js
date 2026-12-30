// Estantería de madera, vacía o con libros
// width: 0.3..4
// height: 0.3..3
// depth: 0.15..0.6
// shelves: 1..12 huecos en altura
// back: con trasera
// books: 0..1 cuánto llenan los libros cada balda; 0, ninguno
// seed: otros libros
// wood: wood | pine | walnut | mahogany | old-wood
const { width = 0.9, height = 1.9, depth = 0.3, shelves = 5, back = true, books = 0, seed: s = 1, wood = "wood" } = args
seed(s)
const m = material.create(wood, { preset: wood }), t = 0.02, base = min(0.07, height * 0.06), room = (height - base - t) / shelves
const bar = (name, size, at) => { const b = mesh.box(name, { size, at, material: m }); mesh.bevel(b, { width: 0.0015, segments: 2 }); return b }
for (const x of [-1, 1]) bar("costado", [t, depth, height], [x * (width / 2 - t / 2), 0, height / 2])
for (const i of range(shelves + 1)) {
  const z = base + i * room
  bar("balda", [width - 2 * t + 0.001, depth - 0.012, t], [0, i === shelves ? 0 : -0.002, z + t / 2])
  const fill = books * random(0.75, 1.15), long = (width - 2 * t - 0.01) * min(1, fill)
  if (i < shelves && books && long > 0.06) component.create("libros", { kind: "books", args: { length: long, height: min(0.27, (room - t) * 0.86), seed: s * 31 + i, lean: fill < 0.95 }, at: [-width / 2 + t + 0.004, -depth / 2 + 0.025, z + t] })
}
bar("zócalo", [width - 2 * t + 0.001, 0.016, base + 0.002], [0, -depth / 2 + 0.03, base / 2])
if (back) mesh.box("trasera", { size: [width - 0.01, 0.006, height - base], at: [0, depth / 2 - 0.004, (height + base) / 2 - 0.002], material: m })
