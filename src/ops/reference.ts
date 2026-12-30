// Enganchar una foto a una cámara: se averigua desde dónde se hizo, y desde ahí se compara el modelo con ella. Vale desde el
// principio (sin modelo, la foto se pone de pie en el origen y a su tamaño) y también con el modelo a medias.

import { type Vec3, DEG, aimEuler, boxCenter, boxSize, boxUnion, boxValid, emptyBox, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { sceneBox, worldBox, worldMatrix } from "../core/doc.ts"
import { portrayed } from "../core/eye.ts"
import { KultureError } from "../core/errors.ts"
import { type CameraDef, type CameraPhoto, DEFAULT_CAMERA } from "../core/scene.ts"
import { VIEWS } from "../look/views.ts"
import type { Freedom, Orbit } from "../ref/pose.ts"
import { addSubject, openImage, readSubject, referenceOf, spotIn } from "../ref/reference.ts"
import { doubtsOf, spanOf } from "../ref/ruler.ts"
import { FORMATS } from "../io/image.ts"
import { cameraObj, glass, viewAngles } from "./scene.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const pose = lazily(import.meta.url)<typeof import("../ref/pose.ts")>("../ref/pose.ts")

/** Las vistas que son un alzado o una planta: sin más datos, la foto se toma por un plano, sin perspectiva. */
const FLAT = ["front", "back", "left", "right", "top", "bottom"]
const r1 = (n: number): number => Math.round(n * 10) / 10

/** Una cámara de la escena, contada como la que rodea a lo que mira. */
export function orbitOf(tx: Tx, id: string): Orbit {
  const o = cameraObj(tx, id), w = worldMatrix(tx.state, o), eye: Vec3 = [w[12], w[13], w[14]], back = v3.norm([w[8], w[9], w[10]]), aim = o.camera.aim ?? v3.sub(eye, back), dist = Math.max(1e-6, v3.dist(eye, aim))
  return { az: Math.atan2(back[0], -back[1]) / DEG, el: Math.asin(Math.min(1, Math.max(-1, back[2]))) / DEG, roll: o.camera.roll ?? 0, aim, dist, lens: o.camera.lens, ortho: o.camera.ortho ?? null }
}

/** Una cámara sin perspectiva da igual a qué distancia esté, pero tiene que quedar por fuera de todo. */
function outside(tx: Tx, o: Orbit): Orbit {
  const all = sceneBox(tx.state), dir: Vec3 = [Math.sin(o.az * DEG) * Math.cos(o.el * DEG), -Math.cos(o.az * DEG) * Math.cos(o.el * DEG), Math.sin(o.el * DEG)]
  const far = boxValid(all) ? v3.dot(dir, dir.map((v, k) => (v > 0 ? all.max[k] : all.min[k])) as Vec3) - v3.dot(dir, o.aim) : 0
  return { ...o, dist: Math.max(far + (boxValid(all) ? v3.len(boxSize(all)) * 0.1 : 0) + 0.1, o.ortho ?? 1) }
}

defineOp({
  name: "camera.match",
  label: "Casar con una foto",
  summary:
    "Engancha una foto de referencia a una cámara puesta donde se hizo la foto; desde entonces, look { compare: \"<cámara>\" } dice qué sobra, qué falta y qué mover. La vista: `view` para un alzado (front, right, top…: sin perspectiva), `azimuth` + `elevation` a ojo para una foto en perspectiva (con el modelo ya empezado, se afinan solos), o view: \"auto\" para que la busque por la silueta (hace falta modelo). `height` o `width` es lo que mide de verdad el sujeto. Sin modelo todavía, la foto queda de pie en el origen y a su tamaño. Con `id`, vuelve a ajustar una que ya tiene foto.",
  params: {
    image: S.str(`Foto o dibujo dentro de proyectos/ (${FORMATS}).`, { optional: true }),
    id: S.ref("Cámara que ya tiene foto, para volver a ajustarla o cambiar algo de lo que se dijo.", { optional: true }),
    name: S.str("Nombre de la cámara nueva.", { optional: true }),
    view: S.str(`Desde dónde está hecha: ${FLAT.join(", ")} (alzados, sin perspectiva) o "auto".`, { optional: true }),
    azimuth: S.num("Desde dónde, a ojo, en grados: 0 = de frente (−Y), 90 = desde la derecha (+X).", { optional: true }),
    elevation: S.num("Desde qué altura, a ojo, en grados.", { optional: true, min: -90, max: 90 }),
    lens: S.num("Focal en mm, si se sabe. Con ella, la foto tiene perspectiva.", { optional: true, min: 8, max: 600 }),
    ortho: S.bool("Sin perspectiva (un plano, un dibujo técnico). Por defecto, sí en los alzados y no en lo demás.", { optional: true }),
    height: S.num("Alto real del sujeto, en metros.", { optional: true, min: 1e-6 }),
    width: S.num("Ancho real de lo que se ve del sujeto, de lado a lado, en metros.", { optional: true, min: 1e-6 }),
    target: S.refs("Con qué se compara (por defecto, todo lo visible menos el suelo).", { optional: true }),
    subject: S.any('Qué es el sujeto en la foto: "auto" (se busca solo), "all" (toda la foto) o { box: [izq, arriba, der, abajo], inside: [[x, y]…], outside: [[x, y]…], outline: [[x, y]…] }, de 0 a 1 o en píxeles. Un punto de inside u outside vale por toda su zona; outline es el contorno a ojo, y se ajusta solo al borde. Con `id` se suma a lo dicho antes ("auto" lo borra). Los puntos se leen en la cuadrícula de look { reference }.', { optional: true }),
    points: S.arr(S.obj({ at: S.vec3("Dónde está, en el mundo."), px: S.vec2("Dónde cae en la foto: de 0 a 1 o en píxeles.") }, "Un punto reconocido."), "Puntos reconocidos en la foto: con 4 o más se calcula la cámara exacta, sin mirar siluetas.", { optional: true }),
    refine: S.bool("Afinar con la silueta del modelo (por defecto, sí). false: la vista tal como se dice.", { default: true }),
    active: S.bool("Usarla también para el render (por defecto, sí si no hay otra).", { optional: true }),
  },
  examples: [{ image: "fotos/silla.jpg", view: "front", height: 0.82 }, { image: "fotos/radio.png", azimuth: 30, elevation: 15, height: 0.21 }, { image: "fotos/radio.png", view: "auto" }, { id: "foto", subject: { inside: [[0.42, 0.7]] } }],
  run(tx, p) {
    const old = p.id ? cameraObj(tx, p.id) : null, before = old?.camera.photo ?? null
    if (!p.image && !before) throw new KultureError("bad_params", old ? `La cámara "${old.id}" no tiene ninguna foto.` : "Falta `image`: la foto con la que comparar.", { path: "image", hint: "Va dentro de proyectos/, con su ruta desde ahí.", example: { op: "camera.match", image: "fotos/silla.jpg", view: "front", height: 0.82 } })
    const { ref, image } = p.image ? openImage(p.image) : openImage(before!.image), pixels: [number, number] = [image.width, image.height]
    // Lo que ya se dijo de esta foto sigue valiendo al volver a ajustarla: su tamaño de verdad y su focal
    const told = { ...before?.known, ...(p.height !== undefined || p.width !== undefined ? { height: undefined, width: undefined } : {}), ...(p.ortho ? { lens: undefined } : {}), ...Object.fromEntries((["height", "width", "lens"] as const).flatMap((k) => (p[k] === undefined ? [] : [[k, p[k]]]))) }, known = Object.fromEntries(Object.entries(told).filter(([, v]) => v !== undefined)) as NonNullable<CameraPhoto["known"]>
    p = { ...p, height: known.height, width: known.width, lens: known.lens }
    const photo: CameraPhoto = { image: ref, pixels, subject: p.subject === undefined && before ? before.subject : addSubject(before?.image === ref ? before.subject : null, readSubject(p.subject, pixels)), target: p.target ?? before?.target ?? null, ...(Object.keys(known).length ? { known } : {}) }
    const reference = referenceOf(photo), { sample: s, small } = reference, { w: W, h: H } = s.picture, aspect = W / H, [x0, y0, x1, y1] = s.fine, k = pixels[0] / W
    if (!s.area) throw new KultureError("no_effect", "No encuentro ningún sujeto en la foto: no hay nada que destaque del fondo.", { path: "subject", hint: "Dime dónde está con una caja, o usa toda la foto.", example: { subject: { box: [0.2, 0.1, 0.8, 0.95] } } })

    const ids = (photo.target ?? portrayed(tx.state).map((o) => o.id)).map((id) => tx.obj(id).id), stage = render().setStage(tx.state, { ...(ids.length ? { focus: ids } : {}), only: true, mode: "shaded" }), model = ids.length > 0 && stage.items.length > 0
    if (photo.target && !model) throw new KultureError("bad_params", `"${photo.target.join(", ")}" no tiene nada que se vea.`, { path: "target" })
    const box = stage.items.reduce((b, it) => boxUnion(b, worldBox(tx.state, it.obj)), emptyBox()), tall = model ? box.max[2] - box.min[2] : 0
    const auto = p.view === "auto", said = p.view !== undefined || p.azimuth !== undefined || p.elevation !== undefined
    if (p.view !== undefined && !auto && !VIEWS[p.view]) viewAngles(p, [0, 0])
    const flat = p.ortho ?? (p.lens !== undefined || p.points || auto ? false : FLAT.includes(p.view) && p.azimuth === undefined && p.elevation === undefined ? true : !said && old ? !!old.camera.ortho : false)
    if (flat && p.lens !== undefined) throw new KultureError("bad_params", "Una foto sin perspectiva no tiene focal: usa `lens` u `ortho`, no los dos.", { path: "lens" })
    if (p.height !== undefined && p.width !== undefined && Math.abs((p.width / p.height) * ((y1 - y0) / (x1 - x0)) - 1) > 0.15 && flat)
      tx.warnings.push(`En la foto, el sujeto mide ${r3((x1 - x0) / (y1 - y0))} veces más de ancho que de alto, y con las medidas dadas serían ${r3(p.width / p.height)}. Uso el alto.`)
    const upright = Math.abs(viewAngles(auto ? {} : p, [0, 0])[1]) < 60
    if (p.height !== undefined && !upright && p.width === undefined && !p.points) throw new KultureError("bad_params", "Desde arriba no se ve el alto: da el ancho (`width`).", { path: "height", example: { view: "top", width: 0.6 } })

    /** Metros por píxel de la foto de trabajo, si se sabe lo que mide de verdad. */
    const scale = p.height !== undefined && upright ? p.height / (y1 - y0) : p.width !== undefined ? p.width / (x1 - x0) : null
    let orbit: Orbit, note: string | undefined, rivals: { azimuth: number; elevation: number; overlap: number }[] = [], misses: { worst: number; mean: number; point: number } | null = null
    const [az, el] = auto || !said ? [0, 0] : viewAngles(p, [0, FLAT.includes(p.view) ? 0 : 10])

    if (p.points) {
      if (p.points.length < 4) throw new KultureError("bad_params", `Con ${p.points.length} puntos no basta: hacen falta 4 o más, que no estén todos en el mismo plano si se puede.`, { path: "points", example: { points: [{ at: [0, 0, 0], px: [0.31, 0.88] }, { at: [0.6, 0, 0], px: [0.7, 0.86] }, { at: [0.6, 0.5, 0], px: [0.78, 0.7] }, { at: [0, 0, 0.9], px: [0.3, 0.2] }] } })
      const pairs = p.points.map((q: any, i: number) => ({ at: q.at as Vec3, to: spotIn(q.px, pixels, `points[${i}].px`) }))
      const r = pose().fromPoints(pairs, aspect, { free: [true, true, true, true, true, true, !flat && p.lens === undefined], prior: p.points.length < 6 || flat ? pose().USUAL : (o) => pose().USUAL(o).map((q) => ({ off: q.off / 4, by: q.by.map((v) => v / 4) })) }, { ortho: flat, ...(p.lens !== undefined ? { lens: p.lens } : {}), ...(said && !auto ? { near: { az, el } } : {}) })
      const off = r.off.map((v) => v * pixels[0]), worst = off.indexOf(Math.max(...off))
      misses = { worst: r1(off[worst]), mean: r1(off.reduce((a, b) => a + b, 0) / off.length), point: worst }
      if (off[worst] > pixels[0] * 0.02) tx.warnings.push(`Los puntos no cuadran entre sí: el ${worst + 1}.º se queda a ${Math.round(off[worst])} píxeles de donde debería. Repasa sus coordenadas.`)
      orbit = r.orbit
    } else if (model && (p.refine || auto)) {
      const points = pose().scatter(stage.items, 12_000), center = boxCenter(box)
      if (!said && !old && !flat) note = "No se ha dicho desde dónde está hecha: la he buscado por la silueta."
      if (flat) {
        const size = scale !== null ? scale * Math.max(W, H) : Math.max(1e-6, v3.len(boxSize(box)))
        const from: Orbit = !said && old?.camera.ortho ? { ...orbitOf(tx, old.id), ...(scale !== null ? { ortho: size } : {}) } : pose().seat(s, points, { az, el, roll: 0, aim: center, dist: 1, lens: 50, ortho: size }, scale !== null)
        orbit = pose().refine(s, stage, outside(tx, from), { free: [false, false, false, true, true, scale === null, false] })
      } else {
        const near = auto && p.azimuth === undefined && p.elevation === undefined ? null : said && !auto ? { az, el, within: 35 } : old && !auto ? { az: orbitOf(tx, old.id).az, el: orbitOf(tx, old.id).el, within: 25 } : auto ? { az: p.azimuth ?? 0, el: p.elevation ?? 10, within: 35 } : null
        const how: Freedom = { free: [true, true, true, true, true, true, p.lens === undefined], prior: (o) => [...pose().USUAL(o), ...(near ? [{ off: ((((o.az - near.az + 180) % 360) + 360) % 360 - 180) / 14, by: [1 / 14, 0, 0, 0, 0, 0, 0] }, { off: (o.el - near.el) / 12, by: [0, 1 / 12, 0, 0, 0, 0, 0] }] : [])] }
        const found = pose().search(s, small, stage, how, { ...(p.lens !== undefined ? { lens: p.lens } : {}), ...(near ? { near } : {}) })
        if (!found.length) throw new KultureError("no_effect", "No consigo que el modelo se parezca a la foto desde ningún lado.", { hint: "Di desde dónde está hecha con azimuth y elevation, y qué es el sujeto con subject." })
        orbit = found[0].orbit
        rivals = found.slice(1).filter((f) => f.value > found[0].value - 0.05).map((f) => ({ azimuth: r1(f.orbit.az), elevation: r1(f.orbit.el), overlap: r3(f.overlap) }))
        // El modelo puede no medir lo que mide el sujeto: la cámara va donde estaría si midiera lo que debe
        const eye = pose().eyeFrom(orbit, aspect), seen = (2 * eye.tanX * v3.dot(v3.sub(center, eye.eye), eye.forward)) / W, times = p.height !== undefined && tall > 0 ? p.height / tall : p.width !== undefined ? p.width / ((x1 - x0) * seen) : 1, base: Vec3 = [center[0], center[1], box.min[2]]
        orbit = { ...orbit, aim: v3.add(base, v3.scale(v3.sub(orbit.aim, base), times)), dist: orbit.dist * times }
      }
    } else {
      if (auto) throw new KultureError("bad_params", "Sin modelo no se puede adivinar desde dónde está hecha la foto.", { path: "view", hint: 'Di la vista ("front", "right"…) o azimuth y elevation a ojo; cuando haya modelo, camera.match { id } la afina.', example: { azimuth: 30, elevation: 15 } })
      if (!said && !old) note = "No se ha dicho desde dónde está hecha: la tomo como un alzado de frente."
      const plain = flat || (!said && !old), px = scale ?? 1 / (y1 - y0)
      if (scale === null) note = `${note ? `${note} ` : ""}No se ha dicho cuánto mide (height o width): supongo 1 m de alto.`
      if (plain) {
        // De pie en el origen: el centro de su base, en el (0, 0, 0). En planta, el centro de su caja
        const o: Orbit = { az, el, roll: 0, aim: [0, 0, 0], dist: 1, lens: 50, ortho: px * Math.max(W, H) }, e = pose().eyeFrom(o, aspect), across = (W / 2 - (x0 + x1) / 2) * px, up = (upright ? y1 : (y0 + y1) / 2) - H / 2
        orbit = outside(tx, { ...o, aim: v3.add(v3.scale(e.right, across), v3.scale(e.up, up * px)) })
      } else {
        // Una caja de pie que, vista desde ahí, ocupe lo que ocupa el sujeto: su alto se sabe, su ancho se busca
        const tallest = p.height ?? 1, want = Math.log((x1 - x0) / (y1 - y0)), start: Orbit = { az, el, roll: 0, aim: [0, 0, tallest / 2], dist: tallest * 3, lens: p.lens ?? 50, ortho: null }
        const boxed = (w: number): { orbit: Orbit; miss: number; seen: number } => {
          const c = Array.from({ length: 8 }, (_, i) => [i & 1 ? w / 2 : -w / 2, i & 2 ? w / 2 : -w / 2, i & 4 ? tallest : 0]).flat(), orbit = pose().seat(s, c, start), e = pose().eyeFrom(orbit, aspect), xs: number[] = [], ys: number[] = []
          for (let i = 0; i < 24; i += 3) {
            const d = v3.sub([c[i], c[i + 1], c[i + 2]], e.eye), z = v3.dot(d, e.forward)
            xs.push(v3.dot(d, e.right) / z)
            ys.push(v3.dot(d, e.up) / z)
          }
          return { orbit, miss: Math.log((Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys))) - want, seen: (2 * e.tanX * v3.dot(v3.sub([0, 0, tallest / 2], e.eye), e.forward)) / W }
        }
        let lo = tallest * 0.02, hi = tallest * 30
        for (let i = 0; i < 40; i++) {
          const mid = Math.sqrt(lo * hi)
          if (boxed(mid).miss > 0) hi = mid
          else lo = mid
        }
        const b = boxed(Math.sqrt(lo * hi)), times = p.height === undefined && p.width !== undefined ? p.width / ((x1 - x0) * b.seen) : 1
        orbit = { ...b.orbit, aim: v3.scale(b.orbit.aim, times), dist: b.orbit.dist * times }
        note = `${note ? `${note} ` : ""}La perspectiva es aproximada mientras no haya modelo: con un primer volumen, camera.match { id } la afina.`
      }
    }
    if (flat) orbit = outside(tx, orbit)

    const camera: CameraDef = { ...DEFAULT_CAMERA, ...old?.camera, lens: r1(orbit.lens), aim: orbit.aim, ortho: orbit.ortho, roll: Math.abs(orbit.roll) < 0.02 ? 0 : r3(orbit.roll), photo }
    const eye = pose().eyeFrom(orbit, aspect), t = eye.eye, r = aimEuler(t, orbit.aim, camera.roll)
    const id = old ? tx.update(old.id, { camera, t, r, parent: null }).id : tx.add({ name: p.name ?? "foto", camera, t, r }).id
    if (p.active ?? !tx.scene.camera) tx.setScene({ camera: id })
    tx.focus(orbit.aim)

    const fit = model ? pose().judge(s, stage, orbit) : null, middle: Vec3 = model ? boxCenter(box) : [0, 0, 0], metres = (2 * eye.tanX * (eye.ortho ? 1 : Math.max(1e-6, v3.dot(v3.sub(middle, eye.eye), eye.forward)))) / W
    const unsure = reference.doubts.map((d) => `[${d.at.join(", ")}], tomada por ${d.taken === "subject" ? "sujeto" : "fondo"}`)
    if (!s.whole && (s.sure < 0.75 || unsure.length)) tx.warnings.push(`${s.sure < 0.75 ? `No estoy seguro de qué es el sujeto en la foto (${s.sure}).` : ""}${unsure.length ? ` Dudo de ${unsure.length > 1 ? `${unsure.length} zonas` : "una zona"}: ${unsure.join("; ")}.` : ""} Mira el recorte con look { reference: "${id}" } y, si coge de más o de menos, corrígelo: camera.match { id: "${id}", subject: { inside: [[x, y]], outside: [[x, y]] } }.`.trim())
    if (rivals.length) tx.warnings.push(`La foto cuadra casi igual desde ${rivals.map((q) => `azimuth ${q.azimuth}, elevation ${q.elevation}`).join(" o ")}: si no es ésta, dilo con azimuth y elevation.`)
    return {
      id, image: ref, pixels, azimuth: r1(((((orbit.az + 180) % 360) + 360) % 360) - 180), elevation: r1(orbit.el), ...glass(camera), distance: r3(orbit.dist), position: rv(t), aimsAt: rv(orbit.aim),
      ...(fit ? { overlap: r3(fit.overlap) } : {}), ...(misses ? { misses: { meanPx: misses.mean, worstPx: misses.worst, worst: misses.point } } : {}),
      subject: { box: [x0, y0, x1, y1].map((v) => Math.round(v * k)), covers: r3(s.area / (W * H)), sure: s.sure, ...doubtsOf(reference) },
      ...spanOf(eye, (x1 - x0) * metres, (y1 - y0) * metres), cmPerPixel: Number(((metres / k) * 100).toPrecision(3)), active: tx.scene.camera === id, ...(note ? { note } : {}),
    }
  },
})
