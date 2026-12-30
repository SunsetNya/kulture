// Rueda con neumático, llanta de radios y buje; gira sobre X y apoya en z = 0
// radius: 0.05..2 exterior
// width: 0.02..1
// rim: 0.3..0.85 radio de la llanta, en parte del total
// spokes: 3..24
// tread: 0..80 tacos del dibujo
// metal: brushed-aluminum | steel | chrome | iron | brass
const { radius = 0.33, width = 0.21, rim = 0.64, spokes = 5, tread = 48, metal = "brushed-aluminum" } = args
const goma = material.create("rubber", { preset: "rubber" }), m = material.create(metal, { preset: metal }), R = radius, r = R * rim, w = width / 2, e = R - r, z = R
const turn = { at: [0, 0, z], rotate: [0, 90, 0] }
// El perfil del neumático: talón, flanco abombado, hombro y banda
const cara = [[r, -w * 0.72], [r + e * 0.12, -w * 0.86], [r + e * 0.45, -w], [r + e * 0.78, -w * 0.96], [r + e * 0.95, -w * 0.82], [R - e * 0.03, -w * 0.6]], perfil = [...curve([...cara, ...[...cara].reverse().map(([a, b]) => [a, -b])], 4)]
mesh.lathe("neumático", { profile: [...perfil, perfil[0]], segments: 128, material: goma, smooth: 60, ...turn })
if (tread) {
  const paso = TAU / tread, taco = mesh.box("taco", { size: [w * 0.58, R * paso * 0.66, e * 0.09], at: [-w * 0.34, 0, z + R - e * 0.045], material: goma })
  mesh.bevel(taco, { width: e * 0.012, segments: 1 })
  const c = [0, 0, -(R - e * 0.045)]
  modifier.add(taco, { type: "array", count: tread, around: "x", center: c })
  const b = mesh.box("taco", { size: [w * 0.58, R * paso * 0.66, e * 0.09], at: [w * 0.34, 0, z + R - e * 0.045], material: goma })
  mesh.bevel(b, { width: e * 0.012, segments: 1 })
  modifier.add(b, { type: "array", count: tread, around: "x", center: c })
  // Las dos filas, al tresbolillo
  object.transform(b, { move: [0, sin(paso / 2) * (R - e * 0.045), (cos(paso / 2) - 1) * (R - e * 0.045)], rotate: [deg(paso) / 2, 0, 0] })
}
mesh.lathe("llanta", { profile: [[r * 0.93, -w * 0.72], [r * 1.05, -w * 0.78], [r * 1.05, -w * 0.7], [r * 0.99, -w * 0.62], [r * 0.95, 0], [r * 0.99, w * 0.62], [r * 1.05, w * 0.7], [r * 1.05, w * 0.78], [r * 0.93, w * 0.72], [r * 0.88, 0], [r * 0.93, -w * 0.72]], segments: 128, material: m, ...turn })
const hub = r * 0.24
mesh.lathe("buje", { profile: [[0, -w * 0.62], [hub * 0.55, -w * 0.62], [hub * 0.62, -w * 0.55], [hub, -w * 0.42], [hub * 1.1, -w * 0.2], [hub * 0.8, w * 0.4], [0, w * 0.4]], segments: 64, material: m, ...turn })
const radio = mesh.loft("radio", { sections: [{ outline: { rect: [w * 0.34, hub * 1.15], radius: hub * 0.12 }, at: [-w * 0.32, 0, hub * 0.7] }, { outline: { rect: [w * 0.24, hub * 0.78], radius: hub * 0.1 }, at: [-w * 0.44, 0, r * 0.55] }, { outline: { rect: [w * 0.2, hub * 0.95], radius: hub * 0.1 }, at: [-w * 0.5, 0, r * 0.95] }], steps: 6, material: m, at: [0, 0, z] })
modifier.add(radio, { type: "array", count: spokes, around: "x", center: [0, 0, 0] })
for (const i of range(5)) { const a = TAU * i / 5; mesh.cylinder("tuerca", { radius: hub * 0.13, height: w * 0.14, segments: 6, at: [-w * 0.53, cos(a) * hub * 0.62, z + sin(a) * hub * 0.62], rotate: [0, 90, 0], material: m, smooth: 20 }) }
