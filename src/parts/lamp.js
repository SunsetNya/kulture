// Lámpara de mesa o de pie, con su pantalla y su luz
// height: 0.25..2
// shade: 0.06..0.4 radio de la pantalla por abajo
// base: ceramic | brass | wood | walnut | marble
// color: de la base, si es de cerámica
// fabric: color de la pantalla
// on: encendida
// level: 0.1..4 cuánta luz da; 1 es una bombilla de casa
const { height = 0.5, shade = 0.16, base = "ceramic", color = "#2f5d62", fabric = "#efe2c4", on = true, level = 1 } = args
const pie = base === "ceramic" ? material.create("loza", { preset: "ceramic", color }) : material.create(base, { preset: base }), laton = material.create("brass", { preset: "brass" })
const pantalla = material.create("pantalla", { preset: "linen", color: fabric, translucency: 0.55 }), tall = height > 0.9, H = min(shade * 1.25, height * 0.45), low = height - H, r = shade * (tall ? 0.7 : 0.55)
if (tall) {
  mesh.lathe("peana", { profile: [[0, 0], [r * 1.2, 0], [r * 1.2, 0.012], [r * 1.1, 0.024], [0.02, 0.034], [0, 0.034]], segments: 72, material: pie })
  mesh.cylinder("tubo", { radius: 0.0095, height: low, segments: 24, at: [0, 0, low / 2 + 0.02], material: laton })
} else mesh.lathe("cuerpo", { profile: [[0, 0], [r * 0.7, 0], ...curve([[r * 0.74, low * 0.012], [r * 0.86, low * 0.08], [r, low * 0.32], [r * 0.82, low * 0.6], [r * 0.34, low * 0.82], [r * 0.24, low * 0.9], [r * 0.28, low * 0.94]], 6), [0, low * 0.94]], segments: 96, material: pie, smooth: 60 })
mesh.cylinder("casquillo", { radius: 0.014, height: 0.06, segments: 24, at: [0, 0, low + 0.01], material: laton })
// Dos láminas pegadas: la tela tiene grueso y la luz la atraviesa
const s = mesh.lathe("pantalla", { profile: [[shade, 0], [shade * 0.72, H]], segments: 96, caps: false, at: [0, 0, low], material: pantalla })
modifier.add(s, { type: "solidify", thickness: 0.0012 })
for (const [q, z] of [[shade, low], [shade * 0.72, height]]) mesh.tube("aro", { path: range(48).map((i) => [cos(TAU * i / 48) * q, sin(TAU * i / 48) * q, z]), closed: true, radius: 0.0022, segments: 8, material: laton })
for (const a of [0, 120, 240]) mesh.tube("varilla", { path: [[0, 0, height - 0.015], [cos(rad(a)) * shade * 0.72, sin(rad(a)) * shade * 0.72, height - 0.002]], radius: 0.0014, segments: 8, material: laton })
const z = low + H * 0.45, bombilla = mesh.sphere("bombilla", { radius: 0.028, segments: 32, rings: 16, at: [0, 0, z], material: on ? material.create("bombilla", { preset: "lamp" }) : material.create("bombilla-apagada", { preset: "frosted-glass" }) })
if (on) light.create("luz", { type: "point", at: [0, 0, z], radius: 0.03, power: 9 * level, color: "#ffd9a8" })
