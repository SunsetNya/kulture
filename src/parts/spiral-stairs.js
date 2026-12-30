// Escalera de caracol con su eje, su barandilla y su pasamanos
// height: 1..8
// radius: 0.5..2
// angle: 90..1080 grados que gira
// rise: 0.14..0.25 contrahuella que se busca
// wood: wood | pine | walnut | mahogany | old-wood
// metal: iron | steel | brass
const { height = 3, radius = 0.85, angle = 400, rise = 0.19, wood = "wood", metal = "iron" } = args
const m = material.create(wood, { preset: wood }), hierro = material.create(metal, { preset: metal }), n = round(height / rise), r = height / n, step = angle / n, w = rad(step) / 2 * 1.12, inner = 0.045
mesh.cylinder("eje", { radius: inner, height: height + 0.95, segments: 48, at: [0, 0, (height + 0.95) / 2], material: hierro })
mesh.sphere("remate", { radius: inner * 1.35, segments: 32, rings: 16, at: [0, 0, height + 0.98], material: hierro })
const arco = range(7).map((i) => lerp(-w, w, i / 6)), cuña = [...arco.map((a) => [cos(a) * radius, sin(a) * radius]), ...[...arco].reverse().map((a) => [cos(a * 1.6) * inner * 1.2, sin(a * 1.6) * inner * 1.2])]
const on = (a, q, z) => [cos(rad(a)) * q, sin(rad(a)) * q, z], rail = 0.92
for (const i of range(1, n + 1)) {
  const a = (i - 0.5) * step, z = i * r
  mesh.shape("peldaño", { outline: cuña, depth: 0.036, bevel: min(0.006, inner * 1.2 * sin(min(w * 1.6, PI / 2)) * 0.3), at: [0, 0, z - 0.018], rotate: [0, 0, a], material: m })
  mesh.cylinder("casquillo", { radius: inner * 1.35, height: 0.05, segments: 32, at: [0, 0, z - 0.03], material: hierro })
  mesh.cylinder("barrote", { radius: 0.0085, height: rail, segments: 16, at: on(a, radius - 0.03, z + rail / 2 - 0.02), material: hierro })
}
const guia = curve.create("guía", { points: range(n * 2 + 1).map((i) => { const u = 0.5 + i * (n - 0.5) / (n * 2); return on((u - 0.5 + 0.5) * step, radius - 0.03, (u + 0.5) * r + rail - 0.02) }), curve: 3 })
mesh.tube("pasamanos", { path: { curve: guia }, radius: 0.02, segments: 20, material: m })
object.set(guia, { visible: false })
return { peldaños: n, contrahuella: r }
