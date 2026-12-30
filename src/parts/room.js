// Habitación: suelo, paredes con sus huecos, puertas, ventanas y rodapié. Se mira desde el frente (−Y)
// width: 1.5..20
// depth: 1.5..20
// height: 2..6
// wall: 0.05..0.6 grueso de las paredes
// front: con la pared de delante; sin ella se ve por dentro como un decorado
// ceiling: con techo
// openings: huecos; si no se dice nada, una ventana al fondo y una puerta a la izquierda. Lista de { wall: "back" | "left" | "right" | "front", kind: "window" | "door" | "hole", x: metros desde el centro de la pared, width, height, sill, args: los de component window o door }
// floor: parquet | tiles | concrete | marble | carpet | wood
// paint: color de las paredes
const { width = 4.5, depth = 3.6, height = 2.6, wall = 0.15, front = false, ceiling = false, openings = null, floor: suelo = "parquet", paint = "#dcd6c8" } = args
const piso = material.create("suelo-" + suelo, { preset: suelo }), pared = material.create("pared", { preset: "plaster", color: paint }), blanco = material.create("esmalte", { color: "#f1efe8", roughness: 0.3, coat: 0.4, coatRoughness: 0.2 })
mesh.box("suelo", { size: [width + 2 * wall, depth + 2 * wall, 0.1], at: [0, 0, -0.05], material: piso })
// Cada pared se levanta tumbada, con sus huecos, y se pone de pie: x a lo largo, y hacia arriba. De frente se ve desde dentro
const paredes = { back: [width + 2 * wall, [0, depth / 2 + wall / 2, 0], 0], left: [depth, [-width / 2 - wall / 2, 0, 0], 90], right: [depth, [width / 2 + wall / 2, 0, 0], -90], ...(front ? { front: [width + 2 * wall, [0, -depth / 2 - wall / 2, 0], 180] } : {}) }
const huecos = openings ?? [{ wall: "back", kind: "window", x: width * 0.13, width: min(1.4, width * 0.45), height: min(1.2, height - 1.15), sill: 0.95 }, ...(depth > 1.3 && height > 2.12 ? [{ wall: "left", kind: "door", x: depth > 2.4 ? 0.6 : 0 }] : [])]
for (const [name, [largo, at, turn]] of Object.entries(paredes)) {
  const own = huecos.filter((o) => o.wall === name).map((o) => { const door = o.kind === "door"; return { x: 0, sill: door ? 0 : o.kind === "hole" ? 0 : 0.95, ...o, width: o.width ?? (door ? 0.9 : 1.2), height: o.height ?? (door ? 2.09 : 1.2) } })
  for (const o of own) check(abs(o.x) + o.width / 2 < largo / 2 && o.sill + o.height < height, "un hueco de " + name + " se sale de la pared")
  group("pared " + name, { at, rotate: [0, 0, turn] }, () => {
    // Una puerta llega hasta el suelo: la pared la rodea
    const doors = own.filter((o) => o.sill <= 0.001).sort((a, b) => a.x - b.x), rest = own.filter((o) => o.sill > 0.001)
    const borde = [[-largo / 2, 0], ...doors.flatMap((o) => [[o.x - o.width / 2, 0], [o.x - o.width / 2, o.height], [o.x + o.width / 2, o.height], [o.x + o.width / 2, 0]]), [largo / 2, 0], [largo / 2, height], [-largo / 2, height]]
    mesh.shape("muro", { outline: { points: borde, holes: rest.map((o) => ({ rect: [o.width, o.height], at: [o.x, o.sill + o.height / 2] })) }, depth: wall, rotate: [90, 0, 0], material: pared })
    let x = -largo / 2 + (name === "back" || name === "front" ? wall : 0)
    const fin = -x
    for (const o of [...doors, null]) {
      const to = o ? o.x - o.width / 2 - 0.045 : fin
      if (to - x > 0.03) mesh.sweep("rodapié", { profile: [[0, 0], [0.014, 0], [0.014, 0.07], [0.008, 0.085], [0, 0.09]], path: [[x, -wall / 2, 0], [to, -wall / 2, 0]], material: blanco })
      if (o) x = o.x + o.width / 2 + 0.045
    }
    for (const o of own) if (o.kind !== "hole") component.create(o.kind === "door" ? "puerta" : "ventana", { kind: o.kind, args: { ...(o.kind === "door" ? { width: o.width - 0.076, height: o.height - 0.039 } : { width: o.width, height: o.height }), wall, ...o.args }, at: [o.x, 0, o.sill] })
  })
}
if (ceiling) mesh.box("techo", { size: [width + 2 * wall, depth + 2 * wall, 0.1], at: [0, 0, height + 0.05], material: pared })
