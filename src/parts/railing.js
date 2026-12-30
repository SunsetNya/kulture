// Barandilla recta, o por una curva de la escena, con sus barrotes repartidos
// along: nombre de una curva; vacío, recta
// length: 0.3..30 si es recta
// height: 0.5..1.4
// gap: 0.06..0.4 entre barrotes, como mucho
// posts: 0.5..4 entre postes, como mucho
// metal: iron | steel | brass | painted
// color: si es pintada
// wood: none | wood | walnut | mahogany | pine pasamanos de madera, o del mismo metal
const { along: guia = "", length: largo = 2, height = 0.95, gap = 0.11, posts = 1.4, metal = "iron", color = "#22262b", wood = "wood" } = args
const m = metal === "painted" ? material.create("esmalte-hierro", { color, roughness: 0.4, coat: 0.3 }) : material.create(metal, { preset: metal }), mano = wood === "none" ? m : material.create(wood, { preset: wood })
const eje = guia || curve.create("eje", { points: [[-largo / 2, 0, 0], [largo / 2, 0, 0]] }), L = guia ? ask({ what: "curve", object: guia }).length : largo, closed = guia ? ask({ what: "curve", object: guia }).closed : false
const paños = max(closed ? 3 : 1, ceil(L / posts)), k = max(1, ceil(L / paños / gap)), poste = mesh.box("poste", { size: [0.036, 0.036, height], material: m })
modifier.add(poste, { type: "array", along: eje, count: closed ? paños : paños + 1, anchor: "bottom", upright: true })
modifier.add(poste, { type: "bevel", width: 0.002, segments: 2 })
for (const i of range(paños)) if (k > 1) {
  const a = i * L / paños, d = L / paños / k, b = mesh.cylinder("barrote", { radius: 0.0065, height: height - 0.11, segments: 12, material: m })
  modifier.add(b, { type: "array", along: eje, count: k - 1, spacing: d, range: [a + d, a + L / paños], anchor: "bottom", offset: [0, 0, 0.085], upright: true })
}
mesh.sweep("travesaño", { profile: { rect: [0.03, 0.012], at: [0, 0.085] }, path: { curve: eje }, material: m })
mesh.sweep("pletina", { profile: { rect: [0.03, 0.01], at: [0, height - 0.018] }, path: { curve: eje }, material: m })
mesh.sweep("pasamanos", { profile: { rect: [0.055, 0.036], radius: 0.014, at: [0, height + 0.004] }, path: { curve: eje }, material: mano })
if (!guia) object.set(eje, { visible: false })
