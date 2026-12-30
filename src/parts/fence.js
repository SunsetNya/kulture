// Valla de jardín, recta o por una curva de la escena
// along: nombre de una curva; vacío, recta
// length: 0.5..100 si es recta
// height: 0.4..2.2
// style: picket | ranch | board tablas en punta, travesaños de rancho o tablas juntas
// posts: 0.8..4 entre postes, como mucho
// finish: painted | wood | pine | old-wood
// color: si es pintada
const { along: guia = "", length: largo = 6, height = 1, style = "picket", posts = 2, finish = "painted", color = "#f2f0ea" } = args
const m = finish === "painted" ? material.create("pintura-valla", { preset: "painted-metal", color, roughness: 0.55, metallic: 0 }) : material.create(finish, { preset: finish })
const eje = guia || curve.create("eje", { points: [[-largo / 2, 0, 0], [largo / 2, 0, 0]] }), c = ask({ what: "curve", object: eje }), L = c.length, n = max(1, ceil(L / posts)), t = 0.09
const poste = mesh.box("poste", { size: [t, t, height * 1.06 + 0.3], material: m })
modifier.add(poste, { type: "extrude", faces: "top", distance: 0.035, scale: 0.25 })
modifier.add(poste, { type: "array", along: eje, count: c.closed ? n : n + 1, anchor: [0, 0, -(height * 1.06 + 0.3) / 2 + 0.3], upright: true })
modifier.add(poste, { type: "bevel", width: 0.004, segments: 2 })
const rails = style === "ranch" ? range(3).map((i) => height * (0.25 + i * 0.32)) : [height * 0.24, height * 0.76]
for (const z of rails) mesh.sweep("travesaño", { profile: { rect: style === "ranch" ? [0.034, 0.13] : [0.034, 0.075], radius: 0.004, at: [style === "ranch" ? 0 : 0.012, z] }, path: { curve: eje }, material: m })
if (style !== "ranch") {
  const w = style === "picket" ? 0.075 : 0.118, step = style === "picket" ? 0.125 : 0.122, h = height * 0.97
  const tabla = mesh.shape("tabla", { outline: style === "picket" ? [[-w / 2, 0.05], [w / 2, 0.05], [w / 2, h - w * 0.7], [0, h], [-w / 2, h - w * 0.7]] : [[-w / 2, 0.05], [w / 2, 0.05], [w / 2, h], [-w / 2, h]], depth: 0.018, bevel: 0.002, segments: 2, rotate: [90, 0, 0], material: m })
  object.apply(tabla)
  modifier.add(tabla, { type: "array", along: eje, count: round(L / step), offset: [0, -0.038, 0], range: [step / 2, L - step / 2], upright: true })
}
if (!guia) object.set(eje, { visible: false })
