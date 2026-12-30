// Escalera recta de madera, con zancas, tabicas y barandilla; los peldaños salen solos de la altura
// height: 0.3..6 de un suelo al otro
// width: 0.5..4
// tread: 0.2..0.4 huella
// rise: 0.12..0.22 contrahuella que se busca; se ajusta para que casen
// risers: con tabicas (cerrada por detrás)
// rail: none | left | right | both barandilla, subiendo
// wood: wood | pine | walnut | mahogany | old-wood
const { height = 2.8, width = 0.95, tread = 0.27, rise = 0.175, risers = true, rail = "both", wood = "wood" } = args
const m = material.create(wood, { preset: wood }), blanco = material.create("esmalte", { color: "#efece4", roughness: 0.35, coat: 0.3 }), n = max(2, round(height / rise)), r = height / n, run = (n - 1) * tread
const box = (name, size, at, mat, w = 0.004) => { const b = mesh.box(name, { size, at, material: mat }); mesh.bevel(b, { width: w, segments: 2 }); return b }
// Sube hacia +Y y empieza en y = 0
for (const i of range(1, n)) {
  box("huella", [width - 0.05, tread + 0.028, 0.034], [0, (i - 0.5) * tread - 0.014, i * r - 0.017], m, 0.008)
}
if (risers) for (const i of range(n)) box("tabica", [width - 0.052, 0.016, r - 0.032], [0, i * tread + 0.008, (i + 0.5) * r - 0.017 + (i === n - 1 ? 0.017 : 0)], blanco, 0.001)
const zanca = [[-0.02, 0], [-0.02, r + 0.05], [run - 0.02, height + 0.05], [run + 0.03, height + 0.05], [run + 0.03, height - 0.24], [0.26, 0]]
for (const s of [-1, 1]) mesh.shape("zanca", { outline: zanca, depth: 0.032, bevel: 0.004, at: [s * (width / 2 - 0.016), 0, 0], rotate: [90, 0, 90], material: blanco })
const slope = atan2(height - r, run - tread), sides = { none: [], left: [-1], right: [1], both: [-1, 1] }[rail]
for (const s of sides) {
  const x = s * (width / 2 - 0.016), z = (y) => (y / tread) * r + r + 0.05, top = 0.84, a = 0.02, b = run - 0.01
  for (const y of [a, b]) {
    box("pilar", [0.075, 0.075, top + 0.2], [x, y, z(y) + top / 2 - 0.02], m, 0.005)
    mesh.sphere("bola", { radius: 0.042, segments: 32, rings: 16, at: [x, y, z(y) + top + 0.115], material: m })
  }
  mesh.sweep("pasamanos", { profile: { rect: [0.06, 0.045], radius: 0.018 }, path: [[x, a, z(a) + top], [x, b, z(b) + top]], material: m })
  const k = round((b - a) / 0.105)
  for (const i of range(1, k)) { const y = lerp(a, b, i / k), low = z(y) - 0.03, h = top + 0.02; mesh.lathe("balaustre", { profile: [[0, 0], [0.013, 0], [0.013, h * 0.12], [0.009, h * 0.15], [0.016, h * 0.3], [0.0105, h * 0.62], [0.012, h * 0.86], [0.012, h], [0, h]], segments: 20, at: [x, y, low], material: blanco }) }
}
return { peldaños: n, contrahuella: r, largo: run }
