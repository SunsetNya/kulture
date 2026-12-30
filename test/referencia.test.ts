// Comparar con una foto: medir en ella, decir qué sobra, qué falta y qué mover, y que hacer lo que dice arregle el modelo.
import { test } from "node:test"
import assert from "./asegura.ts"
import { readImage } from "../src/io/image.ts"
import { fresh, run, near, fails, drawing, photo } from "./ayuda-fotos.ts"

test("un alzado: la foto queda a su tamaño, de pie en el origen, y se mide en ella", () => {
  const { k, save } = fresh()
  // 200 × 400 píxeles que son 0.8 m de alto: 2 mm por píxel. El sujeto no está en el centro de la foto
  save("alzado.png", drawing(500, 600, [100, 80, 200, 400, [60, 90, 160]]))
  const r = k.do({ ops: [{ op: "camera.match", image: "alzado.png", view: "front", height: 0.8 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const [m] = r.results
  assert.deepEqual([m.id, m.cmPerPixel, m.subject.box, m.active, m.pixels], ["foto", 0.2, [100, 80, 300, 480], true, [500, 600]])
  near([m.size.width, m.size.height], [0.4, 0.8], 0.0005, "más fino que un píxel")
  assert.ok(m.ortho > 1.19 && m.ortho < 1.21, "600 píxeles de lado mayor son 1.2 m")
  const q = k.ask({ what: "reference", at: [[100, 80], [0.6, 0.8]], rows: 3 }), [inside] = k.ask({ what: "reference", at: [0.4, 0.5] }).points
  near(q.points[0].at, [-0.2, 0, 0.8], 0.001, "la esquina de arriba a la izquierda")
  near(q.points[1].at, [0.2, 0, 0], 0.001, "la de abajo a la derecha")
  near([q.between.right, q.between.up], [0.4, -0.8], 0.001)
  assert.deepEqual([inside.subject, inside.color, inside.px], [true, "#3c5aa0", [200, 300]])
  assert.match(q.palette[0].color, /^#3[b-d]5[9-b]a[0-1]$/)
  for (const [z, a, b] of q.rows) near([a, b], [-0.2, 0.2], 0.0005, `a ${z} m`)
  // Sin modelo, look enseña el recorte y dice cómo seguir
  const l = k.look({ compare: true })
  assert.equal(l.info.sheet.length, 2)
  assert.match(l.info.note, /reference/)
  fails(() => k.ask({ what: "compare" }), /nada que comparar/)
})

test("dice cuánto falta, dónde y qué mover, y hacerlo lo arregla", () => {
  const { k, save } = fresh()
  // Un cuerpo de 0.4 × 0.8 y un tirador de 6 × 6 cm que sobresale por la derecha a media altura
  save("mueble.png", drawing(500, 600, [100, 80, 200, 400, [60, 90, 160]], [300, 250, 30, 30, [190, 60, 50]]))
  run(k, { op: "camera.match", image: "mueble.png", view: "front", height: 0.8 }, { op: "mesh.box", name: "cuerpo", size: [0.4, 0.3, 0.8], at: [-0.03, 0, 0.4] }, { op: "mesh.box", name: "tirador", size: [0.06, 0.06, 0.06], at: [0.2, 0, 0.43] })
  const good = k.ask({ what: "compare" })
  assert.ok(good.score > 98 && !good.fixes && !good.zones, JSON.stringify(good))
  run(k, { op: "object.transform", target: "tirador", move: [0, 0, 0.15] })
  const bad = k.look({ compare: "foto" }).info, [fix] = bad.fixes
  assert.equal(bad.before, good.score)
  assert.ok(bad.score < good.score)
  assert.deepEqual([fix.do.op, fix.do.target], ["object.transform", "tirador"])
  near(fix.do.move, [0, 0, -0.15], 0.004)
  assert.match(fix.why, /«tirador»: mover 15 cm hacia abajo/)
  assert.deepEqual(bad.zones.map((z: any) => [z.what, z.object ?? z.near]), [["sobra", "tirador"], ["falta", "cuerpo"]])
  near([bad.zones[1].at[0], bad.zones[1].at[2]], [0.2, 0.43], 0.004, "dónde falta")
  run(k, ...bad.fixes.map((f: any) => f.do))
  const again = k.ask({ what: "compare" })
  assert.deepEqual([again.before, again.score > 98, again.fixes], [bad.score, true, undefined])
  // Preguntar otra vez sin tocar nada no es avanzar
  assert.equal(k.ask({ what: "compare" }).before, bad.score)
  // Más ancho de la cuenta: se dice en porcentaje, y por alturas
  run(k, { op: "object.delete", target: "tirador" }, { op: "object.transform", target: "cuerpo", scale: [1.25, 1, 1] })
  const wide = k.ask({ what: "compare" })
  assert.equal(wide.size.differs[1], "0.0 %")
  assert.match(wide.size.differs[0], /^\+/)
  for (const [, photo, yours] of wide.widths) assert.ok(yours > photo, `${photo} ${yours}`)
})

test("con el render se comparan también los colores, y el que propone acerca", async () => {
  const { k, save } = fresh()
  const base = [{ op: "mesh.sphere", name: "bola", radius: 0.2, at: [0, 0, 0.2] }, { op: "material.create", name: "pintura", color: "#3f8f4a", roughness: 1 }, { op: "material.assign", target: "bola", material: "pintura" }, { op: "scene.studio" }, { op: "scene.set", aspect: 1, floor: "none", background: "#d8d8d8", tone: "neutral" }]
  run(k, ...base, { op: "camera.frame", name: "verdad", azimuth: 0, elevation: 10, fill: 0.6 })
  const how = { width: 200, samples: 12, wait: 60, device: "cpu", quality: "preview" }
  save("bola.png", (await k.render({ ...how, camera: "verdad" })).png)
  run(k, { op: "camera.match", image: "bola.png", azimuth: 0, elevation: 10 }, { op: "material.update", id: "pintura", color: "#a04040" })
  const r = await k.render({ ...how, compare: "foto" }), [c] = r.info.compare.colors
  assert.deepEqual([r.status, r.info.size, c.material, c.do.op], ["done", [200, 200], "pintura", "material.update"])
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)), off = (h: string) => Math.hypot(...rgb(h).map((v, i) => v - rgb("#3f8f4a")[i]))
  assert.ok(off(c.do.color) < 25 && off("#a04040") > 100, `${c.do.color}`)
  run(k, c.do)
  const s = await k.render({ ...how, compare: true })
  assert.equal(s.info.compare.colors, undefined, JSON.stringify(s.info.compare.colors))
  await k.close()
})

test("la hoja, la proporción de la foto, guardar y abrir, y varias fotos a la vez", async () => {
  const { k, save } = fresh()
  save("frente.png", drawing(300, 600, [60, 100, 180, 400, [60, 90, 160]]))
  save("lado.png", drawing(600, 600, [200, 100, 120, 400, [60, 90, 160]]))
  run(k, { op: "mesh.box", name: "armario", size: [0.9, 0.6, 2], at: [0, 0, 1] }, { op: "camera.match", image: "frente.png", view: "front", height: 2, name: "de-frente" }, { op: "camera.match", image: "lado.png", view: "right", height: 2, name: "de-lado", target: "armario" })
  const sheet = readImage(k.look({ compare: "de-frente", size: 256 }).png), look = readImage(k.look({ camera: "de-frente", size: 400 }).png)
  assert.ok(sheet.width > 2.5 * sheet.height / 2.3 && sheet.width < 1600, `${sheet.width}×${sheet.height}`)
  assert.deepEqual([look.width, look.height], [200, 400], "se mira con la proporción de la foto, no con la de la escena")
  const all = k.ask({ what: "compare" })
  assert.deepEqual(all.photos.map((p: any) => [p.camera, p.score > 98]), [["de-frente", true], ["de-lado", true]])
  await k.io({ action: "save", file: "armario" })
  await k.io({ action: "new", force: true })
  await k.io({ action: "open", file: "armario.kulture.json" })
  assert.deepEqual(k.ask({ what: "compare" }).photos.map((p: any) => p.score), all.photos.map((p: any) => p.score))
  // Cambiar otra cosa de la cámara no le quita la foto
  run(k, { op: "camera.update", id: "de-lado", roll: 0 }, { op: "camera.frame", azimuth: 20 })
  assert.deepEqual(k.ask({ what: "compare" }).photos.map((p: any) => p.score > 98), [true, true], "encuadrar otra vista no mueve la cámara de una foto")
  assert.match(k.do({ ops: [{ op: "camera.frame", id: "de-lado" }] }).error.message, /donde se hizo su foto/)
})

test("los errores dicen qué hacer", () => {
  const { k, save } = fresh(), err = (op: Record<string, unknown>) => { const r = k.do({ ops: [{ op: "camera.match", ...op }] }); assert.ok(!r.ok); return `${r.error.message} ${r.error.hint ?? ""} ${JSON.stringify(r.error.example ?? "")}` }
  fails(() => k.look({ compare: true }), /camera\.match/)
  save("a.png", drawing(300, 300, [100, 60, 80, 180, [60, 90, 160]]))
  assert.match(err({}), /Falta `image`/)
  assert.match(err({ image: "no-existe.png" }), /no-existe/)
  assert.match(err({ image: "a.png", view: "auto" }), /Sin modelo no se puede/)
  assert.match(err({ image: "a.png", view: "frontal" }), /front/)
  assert.match(err({ image: "a.png", view: "top", height: 1 }), /width/)
  assert.match(err({ image: "a.png", view: "front", subject: { caja: 1 } }), /box/)
  run(k, { op: "camera.match", image: "a.png", view: "front", height: 0.5 }, { op: "mesh.box", name: "b", size: 0.3 })
  fails(() => k.look({ compare: true, view: "front" }), /no van juntos/)
  fails(() => k.look({ compare: "b" }), /no tiene foto/)
  // Y como se llama en otros programas
  assert.match(k.do({ ops: [{ op: "background.image", image: "a.png" }] }).error.hint, /camera\.match/)
  // Un recorte dicho a mano manda
  save("dos.png", drawing(400, 300, [40, 60, 80, 180, [60, 90, 160]], [260, 60, 80, 180, [170, 60, 50]]))
  const [one] = run(k, { op: "camera.match", image: "dos.png", view: "front", height: 0.5, subject: { box: [0.05, 0.1, 0.4, 0.9] } })
  assert.deepEqual(one.subject.box, [40, 60, 120, 240])
})
