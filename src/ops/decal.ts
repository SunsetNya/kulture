// Pegar una imagen en un sitio de un objeto: etiquetas, logos, cuadros, pantallas, manchas. Es una capa más del
// material, con la foto colocada en el espacio de patrón del objeto: se mueve con él y no toca la malla.

import { type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { DEFAULT_MATERIAL, type Material, isMoved, nextRev, shownTriangles, slug, textureMatrix, textureTriangles, worldMatrix } from "../core/doc.ts"
import { footageInfo, normalizeLayer, normalizePhoto } from "../tex/grammar.ts"
import { HAS } from "../tex/photo.ts"
import { loadShown } from "../tex/reel.ts"
import { FORMATS } from "../io/image.ts"
import type { Layer, Photo } from "../tex/types.ts"
import { Probe } from "../query/probe.ts"
import { type Frame, facingOf, findSpot, innerNote, roundness, sinkAt, turned, upright } from "../query/spot.ts"

defineOp({
  name: "material.decal",
  label: "Pegar una imagen",
  summary:
    "Pega una imagen en un sitio de un objeto, sin tocar su malla: etiqueta, logo, cartel, cuadro, portada, pantalla encendida, matrícula, mancha, pegatina. En superficies redondas (botella, lata, taza) se enrolla. Lo transparente de la imagen deja ver lo de debajo.",
  params: {
    target: S.ref("Objeto de malla."),
    image: S.any(`Una imagen de proyectos/ ("fotos/etiqueta.png"; vale ${FORMATS}), un nombre de la biblioteca o { file, relief, … }. En una pantalla, un vídeo: "tele/programa.mp4" o { video, start, loop }.`),
    facing: S.any('Lado del objeto donde va: "-y" o "front" (el frente), "+z" o "top"… o una dirección [x, y, z] del mundo. Por defecto, el frente.', { optional: true }),
    at: S.vec3("Punto del mundo donde va el centro; se lleva a la superficie. Sin él, el centro de ese lado.", { optional: true }),
    size: S.any('Metros: el ancho (el alto sale de la imagen) o [ancho, alto]. "fit" llena el lado entero estirando la imagen; "cover" lo llena sin deformarla.', { optional: true }),
    turn: S.num("Grados que se gira, en contra del reloj.", { default: 0 }),
    wrap: S.bool("Enrollarla (true) o proyectarla de frente (false). Por defecto lo decide la curva de la superficie.", { optional: true }),
    straight: S.bool("Echarla recta desde `facing`, como un proyector, con su centro justo en `at`: ni se tuerce con la superficie ni se corre al punto que toca. Para una cara hecha sobre una foto de frente, o un dibujo que cubre varias piezas con el mismo encuadre.", { default: false }),
    depth: S.num("Metros por delante y por detrás a los que llega: súbelo si la superficie tiene mucho relieve.", { optional: true, min: 0 }),
    amount: S.num("Cuánto se ve, de 0 a 1.", { default: 1, min: 0, max: 1 }),
    glow: S.num("Da luz con sus propios colores: pantalla 1, letrero 5.", { optional: true, min: 0 }),
    set: S.any("Cómo es lo pegado, además de su dibujo: { roughness, metallic, coat, color… }. Por defecto, papel mate.", { optional: true }),
    name: S.str("Nombre de la capa.", { optional: true }),
  },
  examples: [
    { target: "botella", image: "fotos/etiqueta.png", at: [0, -0.04, 0.12], size: 0.07 },
    { target: "tele", image: "fotos/paisaje.jpg", facing: "-y", size: "fit", glow: 1.5 },
    { target: "caja", image: { file: "fotos/fragil.png" }, facing: "top", size: 0.15, turn: 15, amount: 0.9 },
  ],
  run(tx, p) {
    if (p.straight && p.wrap) throw new KultureError("bad_params", "`straight` va recta y `wrap` la enrolla: una de las dos.", { path: "straight" })
    const o = tx.meshObj(p.target), world = worldMatrix(tx.state, o), toTex = textureMatrix(tx.state, o)
    const photo = normalizePhoto(p.image, "image"), data = loadShown(photo), ratio = data.height / data.width
    if (p.glow !== undefined) photo.glow = p.glow
    // 1) Dónde: un punto de lo que se ve, en el mundo
    const seen = shownTriangles(o), probe = new Probe(seen.positions, seen.normals, world), P = probe.positions, at = p.at as Vec3 | undefined
    const { touch: spot, span, far, inner, ...way } = findSpot(probe, o.id, p.facing, at)
    if (far) tx.warnings.push(`"${o.id}" queda a ${r3(spot.t)} m del punto pedido: la imagen va en el sitio más cercano, ${JSON.stringify(rv(spot.point))}.`)
    if (inner) tx.warnings.push(innerNote(o.id, "la imagen"))
    let { out } = way

    const from = p.straight ? (facingOf(p.facing) ?? ([0, -1, 0] as Vec3)) : null
    if (from) {
      if (isMoved(o)) throw new KultureError("bad_params", `"${o.id}" está posada o doblada: recta solo se echa sobre la forma en reposo.`, { path: "straight", hint: "Vuelve al reposo, pégala y pósala después: irá con ella." })
      out = v3.norm(from)
      // El centro, en la recta que pasa por `at`; a la altura de la superficie
      if (at) spot.point = v3.add(at, v3.scale(out, v3.dot(v3.sub(spot.point, at), out)))
    }

    // 2) Al espacio de patrón. Con una pose o en una tela, por el triángulo tocado: en reposo está en otro sitio
    const rest = textureTriangles(o), moved = isMoved(o)
    const flat = moved ? new Probe(rest.positions, rest.normals, toTex) : null
    const T = m4.mul(toTex, m4.invert(world))
    let carry = (d: Vec3): Vec3 => v3.norm(m4.dir(T, d)), centre = m4.point(T, spot.point)
    if (flat) {
      const t = spot.tri * 9, corner = (a: Float32Array, k: number): Vec3 => [a[t + k * 3], a[t + k * 3 + 1], a[t + k * 3 + 2]], A = P, B = flat.positions
      const e1 = v3.sub(corner(A, 1), corner(A, 0)), e2 = v3.sub(corner(A, 2), corner(A, 0)), E1 = v3.sub(corner(B, 1), corner(B, 0)), E2 = v3.sub(corner(B, 2), corner(B, 0))
      const n = v3.norm(v3.cross(e1, e2)), N = v3.norm(v3.cross(E1, E2)), a11 = v3.dot(e1, e1), a12 = v3.dot(e1, e2), a22 = v3.dot(e2, e2), det = a11 * a22 - a12 * a12 || 1
      centre = v3.add(corner(B, 0), v3.add(v3.scale(E1, spot.u), v3.scale(E2, spot.v)))
      carry = (d) => {
        const d1 = v3.dot(d, e1), d2 = v3.dot(d, e2)
        return v3.norm(v3.add(v3.add(v3.scale(E1, (d1 * a22 - d2 * a12) / det), v3.scale(E2, (d2 * a11 - d1 * a12) / det)), v3.scale(N, v3.dot(d, n))))
      }
      out = v3.dot(out, n) < 0 ? v3.scale(n, -1) : n
    }
    const own = flat ?? new Probe(seen.positions, seen.normals, toTex)
    let away = carry(out), top = carry(upright(out))
    top = v3.norm(v3.sub(top, v3.scale(away, v3.dot(top, away))))
    let right = carry(v3.cross(upright(out), out))
    right = v3.norm(v3.sub(v3.sub(right, v3.scale(away, v3.dot(right, away))), v3.scale(top, v3.dot(right, top))))

    // 3) Medida: la pedida, o la de la zona plana (o redonda) que rodea al punto
    const Q = own.positions, reach = { r0: Infinity, r1: -Infinity, t0: Infinity, t1: -Infinity }
    for (let t = 0; t < Q.length; t += 9) {
      const c = (k: number): Vec3 => [Q[t + k * 3], Q[t + k * 3 + 1], Q[t + k * 3 + 2]], n = v3.norm(v3.cross(v3.sub(c(1), c(0)), v3.sub(c(2), c(0))))
      if (v3.dot(n, away) < 0.94) continue
      const ds = [0, 1, 2].map((k) => v3.sub(c(k), centre))
      if (Math.min(...ds.map((d) => Math.abs(v3.dot(d, away)))) > span * 0.02) continue
      for (const d of ds) {
        const a = v3.dot(d, right), b = v3.dot(d, top)
        reach.r0 = Math.min(reach.r0, a)
        reach.r1 = Math.max(reach.r1, a)
        reach.t0 = Math.min(reach.t0, b)
        reach.t1 = Math.max(reach.t1, b)
      }
    }
    const wide = reach.r1 > reach.r0 ? reach.r1 - reach.r0 : span * 0.3, tall = reach.t1 > reach.t0 ? reach.t1 - reach.t0 : span * 0.3
    let size: [number, number]
    const s = p.size
    if (s === "fit" || s === "cover") {
      const quarter = Math.abs(((p.turn % 180) + 180) % 180 - 90) < 45, W = quarter ? tall : wide, H = quarter ? wide : tall
      size = s === "fit" ? [W, H] : W * ratio >= H ? [W, W * ratio] : [H / ratio, H]
      // Llenar el lado es ponerla en su centro
      if (!at && reach.r1 > reach.r0) centre = v3.add(centre, v3.add(v3.scale(right, (reach.r0 + reach.r1) / 2), v3.scale(top, (reach.t0 + reach.t1) / 2)))
    } else if (s === undefined) size = wide * ratio <= tall ? [wide * 0.6, wide * 0.6 * ratio] : [(tall * 0.6) / ratio, tall * 0.6]
    else if (typeof s === "number" && s > 0) size = [s, s * ratio]
    else if (Array.isArray(s) && s.length === 2 && s.every((n) => typeof n === "number" && n > 0)) size = [s[0], s[1]]
    else throw new KultureError("bad_params", `\`size\` son metros (el ancho o [ancho, alto]), "fit" o "cover" y llegó ${JSON.stringify(s)}.`, { path: "size" })
    const frame: Frame = turned({ centre, right, up: top, out: away }, p.turn)

    // 4) Forma: cuánto se hunde la superficie a los lados dice si es redonda y con qué radio
    const sink = sinkAt(own, frame, span)
    let radius = 0
    if (p.wrap !== false && !flat && !from) {
      radius = roundness(sink, size[0], p.wrap)
      if (p.wrap && !radius) throw new KultureError("no_effect", `La superficie de "${o.id}" no es redonda ahí: no hay nada alrededor de lo que enrollar la imagen.`, { path: "wrap", hint: "Quita `wrap` para pegarla de frente, o gírala (`turn`) si la curva va en la otra dirección." })
      if (radius && size[0] > 2 * Math.PI * radius) {
        tx.warnings.push(`La imagen es más ancha que la vuelta entera (${r3(2 * Math.PI * radius)} m): se ajusta a ella.`)
        size = [2 * Math.PI * radius, size[1] * ((2 * Math.PI * radius) / size[0])]
      }
    }
    let depth = p.depth as number | undefined
    if (depth === undefined && from) {
      // Hasta lo más hondo y lo más salido de lo que mira hacia ahí dentro del recuadro
      depth = 0
      for (let t = 0; t < Q.length; t += 9) {
        const c = [0, 1, 2].map((k): Vec3 => [Q[t + k * 3], Q[t + k * 3 + 1], Q[t + k * 3 + 2]])
        if (v3.dot(v3.cross(v3.sub(c[1], c[0]), v3.sub(c[2], c[0])), away) <= 0) continue
        // También los que asoman por el borde del recuadro
        const ds = c.map((q) => v3.sub(q, centre)), over = (way: Vec3, half: number): boolean => { const l = ds.map((d) => v3.dot(d, way)); return Math.min(...l) <= half && Math.max(...l) >= -half }
        if (over(frame.right, size[0] / 2) && over(frame.up, size[1] / 2)) depth = Math.max(depth, ...ds.map((d) => Math.abs(v3.dot(d, away))))
      }
      depth = depth * 1.02 + 0.01 * Math.min(size[0], size[1])
    } else if (depth === undefined) {
      depth = 0
      const limit = Math.max(size[0], size[1]) * 0.5
      for (let i = -2; i <= 2; i++)
        for (let j = -2; j <= 2; j++) {
          const a = (i / 4) * size[0] * 0.98, b = (j / 4) * size[1] * 0.98
          if (!radius) {
            const d = sink(a, b)
            if (d !== null && Math.abs(d) < limit) depth = Math.max(depth, Math.abs(d))
          } else if (Math.abs(a) < radius * 1.2) {
            const x = radius * Math.sin(a / radius), d = sink(x, b)
            if (d !== null && Math.abs(d) < limit + radius) depth = Math.max(depth, Math.abs(Math.hypot(x, radius - d) - radius))
          }
        }
      depth = depth * 1.4 + 0.03 * Math.min(size[0], size[1])
    }

    // 5) La capa, en un material que solo use este objeto
    const slot = seen.triMaterial[spot.tri], ids = o.materials.length ? o.materials : ["default"], used = ids[slot] ?? ids[0]
    const base = tx.materials.get(used) ?? DEFAULT_MATERIAL
    const place: NonNullable<Photo["place"]> = { center: radius ? v3.sub(centre, v3.scale(away, radius)) : centre, right: frame.right, up: frame.up, out: away, depth, ...(radius ? { radius } : {}) }
    const extra = (p.set ?? {}) as Record<string, unknown>
    const set = {
      ...(base.metallic > 0.5 && !(data.has & HAS.METAL) ? { metallic: 0 } : {}),
      ...(data.has & HAS.ROUGH ? {} : { roughness: p.glow ? 0.25 : 0.55 }),
      ...((base.transmission ?? 0) > 0 ? { transmission: 0 } : {}),
      ...((base.opacity ?? 1) < 1 ? { opacity: 1 } : {}),
      ...extra,
      photo: { ...photo, size, place },
    }
    const layers = [...(base.layers ?? [])]
    const stem = slug(p.name ?? photo.name ?? (photo.maps.color ?? "imagen").replace(/^.*\//, "").replace(/\.\w+$/, ""))
    let name = stem
    for (let n = 2; layers.some((l) => l.name === name); n++) name = `${stem}-${n}`
    const layer = normalizeLayer({ name, set, amount: p.amount }, "decal") as Layer
    let material: Material = { ...base, layers: [...layers, layer], rev: nextRev() }
    const shared = !tx.materials.has(used) || used === "default" || [...tx.objects.values()].some((x) => x.id !== o.id && x.materials.includes(used))
    if (shared) {
      let id = slug(`${base.id}-${o.id}`)
      for (let n = 2; tx.materials.has(id); n++) id = slug(`${base.id}-${o.id}-${n}`)
      material = { ...material, id, name: id }
      const next = [...ids]
      next[ids[slot] ? slot : 0] = id
      tx.update(o.id, { materials: next })
    }
    tx.materials.set(material.id, material)
    tx.materialsTouched.add(material.id)
    tx.focus(spot.point)
    return { id: o.id, material: material.id, layer: name, at: rv(spot.point), size: [r3(size[0]), r3(size[1])], ...(photo.video ? { video: footageInfo(photo.video) } : {}), ...(radius ? { wrapped: true, radius: r3(radius) } : {}), ...(shared ? { note: `"${used}" lo usan otros objetos: la imagen va en una copia, "${material.id}".` } : {}) }
  },
})
