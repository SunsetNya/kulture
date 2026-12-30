// Qué es el sujeto en una foto: lo que se entiende solo, lo que se corrige señalando y dibujar con su contorno.
import { test } from "node:test"
import assert from "./asegura.ts"
import { readImage } from "../src/io/image.ts"
import { fresh, run, near, fails, photo, painted, within, dimmed, plaster, WOOD, taken } from "./ayuda-fotos.ts"

test("el sujeto se separa solo de una pared lisa: huecos, un foco detrás y sombras blandas", () => {
  const { k, save } = fresh(), cut = (image: string) => run(k, { op: "camera.match", image, view: "front", height: 0.5, name: image.slice(0, -4) })[0]
  // Una silla de frente, blanca en una pared blanca (un 7 % más oscura): por el hueco cerrado del respaldo se ve la pared
  save("silla.png", painted(400, 500, (x, y) => dimmed(plaster(x, y), (within(x, y, 120, 60, 280, 440) && !within(x, y, 145, 90, 255, 220) && !within(x, y, 145, 290, 255, 440) ? 0.93 : 1) + (((x * 7 + y * 13) % 5) - 2) * 0.004)))
  const white = cut("silla.png").subject
  near(white.box, [120, 60, 280, 440], 1, "blanca en blanco")
  // Podría ser una sombra en la pared, pero no hay nada más que la eche: es la silla, y no se duda de ella
  assert.equal(white.doubts, undefined, JSON.stringify(white.doubts))
  assert.equal(taken(k, "silla", [0.5, 0.3], [0.33, 0.3], [0.5, 0.5], [0.5, 0.75], [0.1, 0.5]), "-SS--")
  // Un jarrón oscuro delante de un foco: la pared va de casi negra a casi blanca
  save("foco.png", painted(400, 500, (x, y) => {
    const v = 40 + 190 * Math.exp(-(((x - 200) / 150) ** 2 + ((y - 230) / 170) ** 2))
    return within(x, y, 150, 120, 250, 420) ? [70, 40, 34] : [v, v, v + 2]
  }))
  const lit = cut("foco.png").subject
  near(lit.box, [150, 120, 250, 420], 1, "delante de un foco")
  assert.ok(lit.sure > 0.9, `seguro ${lit.sure}`)
  // Una caja con su sombra al lado, en el suelo: es más oscura que la pared, pero no es la caja
  save("sombra.png", painted(500, 400, (x, y) => (within(x, y, 180, 100, 320, 340) ? [60, 90, 160] : dimmed(plaster(x, y), 1 - 0.75 * Math.exp(-(((x - 370) / 90) ** 2 + ((y - 325) / 34) ** 2))))))
  near(cut("sombra.png").subject.box, [180, 100, 320, 340], 1, "sin la sombra")
  // Y con un sol fuerte: la sombra tiene su propio canto, tan limpio como el de la caja
  save("sol.png", painted(500, 400, (x, y) => (within(x, y, 180, 100, 320, 340) ? [60, 90, 160] : dimmed(plaster(x, y), y > 290 && y < 338 && x >= 320 && x < 440 - (338 - y) * 0.8 ? 0.55 : 1))))
  near(cut("sol.png").subject.box, [180, 100, 320, 340], 1, "sin la sombra dura")
})

test("un punto señalado decide toda su zona, lo dicho se acumula, y el contorno a mano llega donde no hay canto", () => {
  const { k, save } = fresh()
  // Un mueble con dos paneles del color de la pared: sin decir nada son huecos
  save("panel.png", painted(600, 400, (x, y) => (within(x, y, 100, 80, 500, 320) && !within(x, y, 130, 110, 285, 290) && !within(x, y, 315, 110, 470, 290) ? WOOD : plaster(x, y))))
  const left: [number, number][] = [[0.345, 0.5], [0.23, 0.3], [0.46, 0.7]], right: [number, number][] = [[0.655, 0.5], [0.54, 0.3], [0.77, 0.7]], seen = () => taken(k, "foto", ...left, ...right)
  run(k, { op: "camera.match", image: "panel.png", view: "front", height: 0.5 })
  assert.equal(seen(), "------")
  run(k, { op: "camera.match", id: "foto", subject: { inside: left[0] } })
  assert.equal(seen(), "SSS---", "un punto vale por todo su panel, y solo por ese")
  run(k, { op: "camera.match", id: "foto", subject: { inside: [right[0]] } })
  assert.equal(seen(), "SSSSSS", "el punto de antes sigue contando")
  run(k, { op: "camera.match", id: "foto", subject: { outside: left[0] } })
  assert.equal(seen(), "---SSS", "lo último dicho de un sitio es lo que vale")
  run(k, { op: "camera.match", id: "foto", subject: "auto" })
  assert.equal(seen(), "------", "empezar de cero")
  // Media caja casi del color de la pared: sola se pierde
  save("perdida.png", painted(500, 400, (x, y) => (within(x, y, 100, 80, 250, 320) ? WOOD : within(x, y, 250, 80, 400, 320) ? dimmed(plaster(x, y), 0.96) : plaster(x, y))))
  const [alone] = run(k, { op: "camera.match", image: "perdida.png", view: "front", height: 0.5, name: "perdida" }), [drawn] = run(k, { op: "camera.match", id: "perdida", subject: { outline: [[0.19, 0.21], [0.81, 0.19], [0.79, 0.81], [0.21, 0.79]] } })
  assert.deepEqual(alone.subject.box, [100, 80, 250, 320])
  near(drawn.subject.box, [100, 80, 400, 320], 2, "con el contorno a mano")
  assert.equal(taken(k, "perdida", [0.3, 0.5], [0.6, 0.5], [0.74, 0.25], [0.74, 0.75], [0.9, 0.5]), "SSSS-")
  // Y si es del mismo color exacto, vale lo dibujado
  save("igual.png", painted(500, 400, (x, y) => (within(x, y, 100, 80, 250, 320) ? WOOD : plaster(x, y))))
  const [same] = run(k, { op: "camera.match", image: "igual.png", view: "front", height: 0.5, name: "igual", subject: { outline: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]] } })
  near(same.subject.box, [100, 80, 400, 320], 5, "donde los colores no dicen nada")
})

test("lo que no tiene claro lo dice, y look { reference } enseña dónde señalar", () => {
  const { k, save } = fresh()
  // Un cajón que podría ser pared en sombra vista por un hueco
  save("cajon.png", painted(500, 400, (x, y) => (within(x, y, 100, 80, 400, 320) ? (within(x, y, 130, 230, 370, 290) ? dimmed(plaster(x, y), 0.75) : WOOD) : plaster(x, y))))
  const first = k.do({ ops: [{ op: "camera.match", image: "cajon.png", view: "front", height: 0.5 }] }), [d] = first.results[0].subject.doubts
  assert.deepEqual([d.n, d.taken, first.results[0].subject.sure < 0.9], [1, "background", true])
  near(d.at, [0.5, 0.65], 0.02, "la duda cae en el cajón")
  assert.match(first.warnings.join(" "), /Dudo de una zona: \[0\.\d+, 0\.\d+\], tomada por fondo.*look \{ reference: "foto" \}/)
  // La hoja: la foto y lo recortado, una junto a otra; y de cerca, solo ese trozo
  const whole = k.look({ reference: true, size: 400 }), close = k.look({ reference: "foto", crop: [0.2, 0.5, 0.8, 0.8], size: 400 }), wide = readImage(whole.png), part = readImage(close.png)
  assert.deepEqual(whole.info.subject.doubts, [d])
  assert.deepEqual([close.info.crop, wide.width > 800, part.width > 800], [[0.2, 0.5, 0.8, 0.8], true, true])
  assert.ok(part.height < wide.height * 0.85, `${part.width}×${part.height} de ${wide.width}×${wide.height}`)
  // Contestar a la duda la quita
  const [said] = run(k, { op: "camera.match", id: "foto", subject: { inside: d.at } })
  assert.deepEqual([said.subject.doubts, said.subject.sure > 0.9, taken(k, "foto", [0.3, 0.6], [0.7, 0.7])], [undefined, true, "SS"])
  fails(() => k.look({ crop: [0.4, 0.1, 0.7, 0.4] }), /look \{ reference \}/)
  fails(() => k.look({ reference: true, view: "front" }), /no van juntos/)
  fails(() => k.look({ reference: true, crop: [0.7, 0.1, 0.4, 0.4] }), /crop/)
  const bad = (subject: unknown) => k.do({ ops: [{ op: "camera.match", id: "foto", subject }] }).error.message
  assert.match(bad({ outline: [[0.1, 0.1], [0.9, 0.9]] }), /al menos 3 puntos/)
  assert.match(bad({ outline: [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]], box: [0.1, 0.1, 0.9, 0.9] }), /no hace falta `box`/)
})

test("el contorno de la foto sirve de dibujo: una placa de pie en su sitio y un jarrón de torno sin su asa", () => {
  const { k, save } = fresh()
  // 300 × 200 mm con un agujero de 100 × 50 descentrado: 1 mm por píxel
  save("placa.png", painted(400, 300, (x, y) => (within(x, y, 50, 50, 350, 250) && !within(x, y, 80, 80, 180, 130) ? WOOD : plaster(x, y))))
  run(k, { op: "camera.match", image: "placa.png", view: "front", height: 0.2, name: "frente" })
  const [plate] = run(k, { op: "mesh.shape", name: "placa", outline: { photo: "frente" }, depth: 0.01 })
  near(plate.size, [0.3, 0.01, 0.2], 0.001, "de pie, mirando al frente")
  near(plate.center, [0, 0, 0.1], 0.001, "donde está en la foto")
  assert.ok(plate.regions.includes("hole"), `${plate.regions}`)
  assert.ok(k.ask({ what: "compare" }).score > 98)
  // Un trozo, y con menos detalle; de lado, la placa mira al lado
  run(k, { op: "camera.match", image: "placa.png", view: "right", height: 0.2, name: "lado" })
  const [piece, side] = run(k, { op: "mesh.shape", name: "trozo", outline: { photo: "frente", crop: [0.5, 0, 1, 1], detail: 0.005 }, depth: 0.01 }, { op: "mesh.shape", name: "costado", outline: { photo: "lado" }, depth: 0.01 })
  near(piece.size, [0.15, 0.01, 0.2], 0.0015, "media placa")
  near(piece.center, [0.075, 0, 0.1], 0.0015, "la mitad derecha")
  near(side.size, [0.01, 0.3, 0.2], 0.001, "de lado")
  // Como sección de un barrido o de una transición va centrada en su recorrido, no a la altura que tenía en la foto
  save("disco.png", painted(300, 300, (x, y) => (Math.hypot(x - 150, y - 150) < 80 ? WOOD : plaster(x, y))))
  const [, bar, pass] = run(k, { op: "camera.match", image: "disco.png", view: "front", height: 0.16, name: "disco" }, { op: "mesh.sweep", name: "barra", profile: { photo: "disco" }, path: [[0, 0, 0], [1, 0, 0]] }, { op: "mesh.loft", name: "paso", sections: [{ outline: { photo: "disco" }, at: 0 }, { outline: { rect: [0.1, 0.1] }, at: 0.5 }] })
  near([...bar.size, ...bar.center], [1, 0.16, 0.16, 0.5, 0, 0], 0.0015, "barrido")
  near([...pass.size, ...pass.center], [0.16, 0.16, 0.5, 0, 0, 0.25], 0.0015, "transición")
  // Un jarrón de verdad, con asa solo a la derecha: del lado limpio sale su perfil
  const real = [[0.05, 0], [0.09, 0.09], [0.04, 0.19], [0.055, 0.24]] as [number, number][], at = (z: number, line: number[][]) => { for (let i = 1; i < line.length; i++) if (line[i][1] >= z && line[i][1] > line[i - 1][1]) return line[i - 1][0] + ((line[i][0] - line[i - 1][0]) * (z - line[i - 1][1])) / (line[i][1] - line[i - 1][1]); return 0 }
  run(k, { op: "object.delete", target: ["placa", "trozo", "costado", "barra", "paso", "frente", "lado", "disco"] }, { op: "material.create", name: "barro", color: "#a0522d" }, { op: "mesh.lathe", name: "jarron", profile: [[0, 0], ...real, [0, 0.24]], segments: 96, material: "barro" }, { op: "mesh.tube", name: "asa", path: [[0.04, 0, 0.2], [0.12, 0, 0.21], [0.13, 0, 0.12], [0.08, 0, 0.09]], curve: 8, radius: 0.008, material: "barro" })
  run(k, { op: "scene.set", aspect: 1 }, { op: "camera.frame", name: "ojo", azimuth: 0, elevation: 0, ortho: true })
  save("jarron.png", photo(k, "ojo"))
  run(k, { op: "object.delete", target: ["jarron", "asa", "ojo"] }, { op: "camera.match", image: "jarron.png", view: "front", height: 0.24, name: "foto" })
  for (const side of ["left", "both"]) {
    const r = k.do({ ops: [{ op: "mesh.lathe", name: `copia-${side}`, profile: { photo: "foto", ...(side === "both" ? {} : { side }) }, segments: 32 }] })
    assert.ok(r.ok, JSON.stringify(r.error))
    // El hueco del asa la separa del cuerpo; con los dos lados se avisa de que no son iguales
    if (side === "both") assert.match((r.warnings ?? []).join(" "), /no es igual por los dos lados|un asa/)
    const { P } = k.doc.state.objects.get(`copia-${side}`).mesh, wide = new Map<number, number>()
    for (let i = 0; i < P.length; i += 3) wide.set(P[i + 2], Math.max(wide.get(P[i + 2]) ?? 0, Math.hypot(P[i], P[i + 1])))
    const line = [...wide].map(([z, r]) => [r, z]).sort((a, b) => a[1] - b[1])
    for (const z of side === "left" ? [0.01, 0.05, 0.09, 0.14, 0.18, 0.22] : [0.01, 0.05, 0.16]) near([at(z, line)], [at(z, real)], 0.0015, `radio a ${z} m`)
  }
  const bad = (op: Record<string, unknown>) => { const { error: e } = k.do({ ops: [op] }); return `${e.message} ${e.hint ?? ""}` }
  assert.match(bad({ op: "mesh.shape", outline: { photo: "nada" } }), /No existe la cámara.*foto/)
  assert.match(bad({ op: "mesh.shape", outline: { photo: "foto", crop: [0, 0, 0.05, 0.05] } }), /ahí no hay sujeto.*look \{ reference/)
  assert.match(bad({ op: "mesh.lathe", profile: { photo: "foto", side: "arriba" } }), /"left"/)
  assert.match(bad({ op: "mesh.lathe", profile: { photo: "foto", lado: "left" } }), /lado/)
  assert.match(bad({ op: "mesh.lathe", profile: [[0.1, 0]] }), /profile/)
})
