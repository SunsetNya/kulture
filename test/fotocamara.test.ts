// Colocar la cámara donde se hizo una foto: con la vista a ojo, con un modelo que aún está mal, con puntos o a ciegas.
import { test } from "node:test"
import assert from "./asegura.ts"
import { eyeOf, onImage } from "../src/core/eye.ts"
import type { Vec3 } from "../src/math/vec.ts"
import { fresh, run, near, fails, photo, RADIO } from "./ayuda-fotos.ts"

test("con una foto en perspectiva y la vista a ojo, encuentra la cámara", () => {
  const { k, save } = fresh()
  run(k, ...RADIO, { op: "scene.set", aspect: 1.2 }, { op: "camera.frame", name: "verdad", azimuth: 32, elevation: 21, lens: 60, fill: 0.7 })
  save("radio.png", photo(k, "verdad"))
  const [m] = run(k, { op: "camera.match", image: "radio.png", azimuth: 20, elevation: 10 })
  near([m.azimuth, m.elevation], [32, 21], 1, "la vista")
  assert.ok(Math.abs(Math.log(m.lens / 60)) < 0.25 && m.overlap > 0.98, `focal ${m.lens}, solape ${m.overlap}`)
  assert.equal(k.ask({ what: "compare" }).fixes, undefined, "lo que está bien no se toca")
  // Con el asa hundida y un mando fuera de su sitio, la cámara no se va detrás del error: se fía de todo lo demás
  run(k, { op: "object.transform", target: ["asa", "poste", "poste-2"], move: [0, 0, -0.045] }, { op: "object.transform", target: "mando", move: [0.05, 0, 0.02] })
  const [n] = run(k, { op: "camera.match", image: "radio.png", azimuth: 20, elevation: 10, name: "otra" })
  near([n.azimuth, n.elevation], [32, 21], 1, "la vista con el modelo mal")
  const { fixes } = k.ask({ what: "compare", id: "otra" })
  assert.ok(fixes.some((f: any) => f.do.target === "mando" && f.do.move[0] < -0.035), JSON.stringify(fixes))
  // Con solo un bloque del tamaño justo, de la silueta se saca poco: la vista se queda cerca de la dicha a ojo, y no se va a otro sitio
  run(k, { op: "mesh.box", name: "bloque", size: [0.3, 0.14, 0.23], at: [0, 0, 0.115] })
  for (const [azimuth, elevation] of [[25, 15], [40, 28], [38, 14]]) {
    const [r] = run(k, { op: "camera.match", image: "radio.png", azimuth, elevation, target: "bloque", name: "en-bloques" })
    near([r.azimuth, r.elevation], [32, 21], Math.max(Math.abs(azimuth - 32), Math.abs(elevation - 21)) + 0.5, "la vista con un bloque")
  }
  run(k, { op: "object.delete", target: "bloque" })
  // Y a ciegas también, con el modelo bien
  run(k, { op: "object.transform", target: ["asa", "poste", "poste-2"], move: [0, 0, 0.045] }, { op: "object.transform", target: "mando", move: [-0.05, 0, -0.02] })
  const [b] = run(k, { op: "camera.match", image: "radio.png", view: "auto", name: "ciega" })
  near([b.azimuth, b.elevation], [32, 21], 1.5, "a ciegas")
})

test("lo que se ve por dentro también coloca la cámara: una bola con un botón", () => {
  const { k, save } = fresh()
  // La silueta es la misma desde todas partes: solo el botón dice desde dónde se mira
  run(k, { op: "material.create", name: "crema", color: "#d8d0c0" }, { op: "material.create", name: "rojo", color: "#a03028" }, { op: "mesh.sphere", name: "bola", radius: 0.2, at: [0, 0, 0.2], material: "crema" }, { op: "mesh.cylinder", name: "boton", radius: 0.07, height: 0.06, at: [0, -0.19, 0.2], rotate: [90, 0, 0], material: "rojo" })
  run(k, { op: "scene.set", aspect: 1 }, { op: "camera.frame", name: "verdad", azimuth: 24, elevation: 16, lens: 60, fill: 0.7 })
  save("bola.png", photo(k, "verdad"))
  const [m] = run(k, { op: "camera.match", image: "bola.png", azimuth: 15, elevation: 8 })
  near([m.azimuth, m.elevation], [24, 16], 2, "la vista de la bola")
})

test("con unos puntos reconocidos, la cámara sale exacta", () => {
  const { k, save } = fresh()
  run(k, ...RADIO, { op: "scene.set", aspect: 1.2 }, { op: "camera.frame", name: "verdad", azimuth: -40, elevation: 28, lens: 35, fill: 0.6 })
  save("radio.png", photo(k, "verdad"))
  const { state } = k.doc, eye = eyeOf(state, state.objects.get("verdad"), 1.2), corners: Vec3[] = [[-0.15, -0.07, 0], [0.15, -0.07, 0], [-0.15, -0.07, 0.18], [0.15, -0.07, 0.18], [-0.15, 0.07, 0.18], [0.15, 0.07, 0.18]]
  const points = corners.map((at) => ({ at, px: onImage(eye, at).slice(0, 2) }))
  const [m] = run(k, { op: "camera.match", image: "radio.png", points })
  near([m.azimuth, m.elevation, m.lens], [-40, 28, 35], 0.4)
  assert.ok(m.misses.worstPx < 1, JSON.stringify(m.misses))
  // Un punto mal puesto se dice, y cuál
  const wrong = points.map((q, i) => (i === 3 ? { ...q, px: [q.px[0] + 0.2, q.px[1]] } : q)), r = k.do({ ops: [{ op: "camera.match", image: "radio.png", points: wrong }] })
  assert.match(r.warnings.join(" "), /no cuadran/)
  fails(() => { const x = k.do({ ops: [{ op: "camera.match", image: "radio.png", points: points.slice(0, 3) }] }); throw Object.assign(new Error(x.error.message), { details: x.error }) }, /4 o más/)
})

test("sin modelo y en perspectiva, la foto se pone a su tamaño; y al reajustar no se olvida lo que mide", () => {
  const { k, save } = fresh()
  run(k, { op: "mesh.box", name: "bloque", size: [0.4, 0.4, 0.5], at: [0, 0, 0.25] }, { op: "camera.frame", name: "verdad", azimuth: 30, elevation: 15, lens: 50, fill: 0.6 })
  save("bloque.png", photo(k, "verdad"))
  run(k, { op: "object.delete", target: ["bloque", "verdad"] })
  const [m] = run(k, { op: "camera.match", image: "bloque.png", azimuth: 30, elevation: 15, height: 0.5 })
  assert.ok(m.spans && !m.size, "en perspectiva no es lo que mide, sino lo que abarca")
  run(k, { op: "mesh.box", name: "bloque", size: [0.4, 0.4, 0.5], at: [0, 0, 0.25] })
  assert.ok(k.ask({ what: "compare" }).score > 95, "un bloque de verdad cae donde está en la foto")
  // Un modelo el doble de grande no arrastra la cámara: la foto sigue siendo de algo de medio metro
  run(k, { op: "object.transform", target: "bloque", scale: 1.6 }, { op: "camera.match", id: "foto" })
  const big = k.ask({ what: "compare" }), { do: d } = big.fixes[0]
  assert.ok(big.score < 60 && Math.abs(d.scale[0] - 1 / 1.6) < 0.04, JSON.stringify(big.fixes))
})
