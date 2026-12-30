// Columna clásica con basa, fuste estriado que se estrecha y capitel
// height: 0.5..12
// radius: 0.05..1 del fuste por abajo
// flutes: 0..32 estrías; 0, lisa
// order: doric | tuscan | ionic
// stone: marble | stone | concrete | granite | stucco
const { height = 3, radius = 0.2, flutes = 20, order = "doric", stone = "marble" } = args
const m = material.create(stone, { preset: stone }), r = radius, top = r * 0.84, base = order === "doric" ? 0 : r * 0.95, cap = r * (order === "ionic" ? 1.05 : 0.95), h = height - base - cap
const slab = (name, w, t, z) => { const b = mesh.box(name, { size: [w, w, t], at: [0, 0, z + t / 2], material: m }); mesh.bevel(b, { width: t * 0.08, segments: 2 }); return b }
if (base) {
  slab("plinto", r * 2.75, r * 0.4, 0)
  const z = r * 0.4, toro = (q, a, k) => range(9).map((i) => [q + k * sin(PI * i / 8), a + k * (1 - cos(PI * i / 8))])
  mesh.lathe("basa", { profile: [[0, z], ...toro(r * 1.15, z, r * 0.14), [r * 1.13, z + r * 0.3], [r * 1.06, z + r * 0.36], ...toro(r * 1.06, z + r * 0.38, r * 0.08), [r * 1.02, z + r * 0.55], [0, z + r * 0.55]], segments: 96, material: m })
}
// El fuste: su sección, con las estrías, sube con el éntasis
const k = flutes ? 8 : 1, n = flutes ? flutes * k : 96, seccion = range(n).map((i) => { const u = flutes ? (i % k) / k : 0, d = flutes ? r * 0.075 * sin(PI * u) ** 0.7 : 0, a = TAU * i / n; return [cos(a) * (r - d), sin(a) * (r - d)] })
mesh.loft("fuste", { sections: range(9).map((i) => { const u = i / 8; return { outline: seccion, at: base + u * h, scale: 1 - (1 - top / r) * u ** 1.7 } }), segments: n, steps: 1, material: m, smooth: 32 })
const z = height - cap
if (order === "ionic") {
  mesh.lathe("equino", { profile: [[0, z], [top, z], [top * 1.03, z + r * 0.08], [top * 1.22, z + r * 0.26], [top * 1.2, z + r * 0.4], [0, z + r * 0.4]], segments: 96, material: m })
  const espiral = range(49).map((i) => { const a = i / 48 * 2.5 * TAU, q = r * 0.42 * 0.86 ** (a / PI * 1.6); return [cos(a - PI / 2) * q, 0, sin(a - PI / 2) * -q] })
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) mesh.sweep("voluta", { profile: { rect: [r * 0.5, r * 0.085], radius: r * 0.02 }, path: espiral.map((p) => [sx * (top * 1.22 + p.x * -1), sy * top * 0.75, z + r * 0.38 + p.z]), up: [0, sy, 0], material: m })
  slab("ábaco", r * 2.3, r * 0.22, z + cap - r * 0.22)
  mesh.box("canal", { size: [top * 2.3, top * 1.9, r * 0.36], at: [0, 0, z + cap - r * 0.4], material: m })
} else {
  mesh.lathe("equino", { profile: [[0, z], [top, z], [top * 1.02, z + r * 0.05], [top * 1.02, z + r * 0.12], [top * 1.08, z + r * 0.16], [top * 1.36, z + r * 0.46], [top * 1.38, z + r * 0.54], [0, z + r * 0.54]], segments: 96, material: m })
  slab("ábaco", r * 2.5, cap - r * 0.53, z + r * 0.53)
}
