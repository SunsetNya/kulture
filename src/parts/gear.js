// Engranaje de dientes rectos con flancos de evolvente; dos con el mismo módulo engranan a (dientes1 + dientes2) · módulo / 2
// teeth: 6..200
// module: 0.0002..0.5 tamaño del diente (diámetro primitivo / dientes)
// thickness: 0.0005..1
// bore: 0..1 radio del agujero del eje; 0, el que toque
// holes: 0..12 aligerado: agujeros en el disco
// hub: con cubo
// metal: steel | brass | iron | bronze | brushed-aluminum
const { teeth = 24, module: mod = 0.005, thickness = 0.012, bore = 0, holes = 5, hub = true, metal = "steel" } = args
const m = material.create(metal, { preset: metal }), R = teeth * mod / 2, base = R * cos(rad(20)), tip = R + mod, root = max(R * 0.3, R - 1.25 * mod), eje = bore || R * 0.16
check(eje < root * 0.8, "el agujero del eje no cabe")
// Evolvente: a qué ángulo está el flanco a cada radio, para que el diente mida la mitad del paso en el diámetro primitivo
const inv = (q) => { const a = acos(min(1, base / q)); return tan(a) - a }, half = PI / 2 / teeth + inv(R), flank = (q) => half - inv(max(q, base))
const pts = []
for (const i of range(teeth)) {
  const a = TAU * i / teeth, from = max(root, base), rs = range(7).map((j) => lerp(from, tip, j / 6)), p = (q, b) => [cos(a + b) * q, sin(a + b) * q], foot = flank(from)
  pts.push(p(root, -foot - 0.12 * PI / teeth), ...(root < from ? [p(from, -foot)] : []), ...rs.slice(1).map((q) => p(q, -flank(q))), ...[...rs].reverse().slice(0, 6).map((q) => p(q, flank(q))), ...(root < from ? [p(from, foot)] : []), p(root, foot + 0.12 * PI / teeth))
}
const ring = (eje * (hub ? 1.75 : 1.2) + root * 0.9) / 2, hr = min((root * 0.9 - eje * (hub ? 1.75 : 1.2)) * 0.36, holes ? ring * sin(PI / holes) * 0.72 : 0)
mesh.shape("rueda", { outline: { points: pts, holes: [{ circle: hub ? eje * 1.3 : eje, segments: 64 }, ...(holes && hr > mod * 0.4 ? range(holes).map((i) => ({ circle: hr, segments: 40, at: [cos(TAU * i / holes) * ring, sin(TAU * i / holes) * ring] })) : [])] }, depth: thickness, bevel: min(mod * 0.12, thickness * 0.1), segments: 2, at: [0, 0, thickness / 2], material: m, smooth: 25 })
if (hub) mesh.lathe("cubo", { profile: [[eje, -thickness * 0.35], [eje * 1.6, -thickness * 0.35], [eje * 1.7, -thickness * 0.25], [eje * 1.7, thickness * 1.25], [eje * 1.6, thickness * 1.35], [eje, thickness * 1.35], [eje, -thickness * 0.35]], segments: 64, at: [0, 0, 0], material: m })
return { diametro: R * 2, exterior: tip * 2 }
