// Operaciones que crean objetos de malla a partir de figuras básicas.

import { type Vec3, m4, v3, rv, sig, boxSize, boxCenter } from "../math/vec.ts"
import { foldedFace, MeshBuilder, PolyMesh } from "../mesh/mesh.ts"
import { agreeSides } from "../mesh/sides.ts"
import * as prim from "../mesh/primitives.ts"
import { OUTLINE_HELP, readOutline } from "../mesh/outline.ts"
import { type Section, extrudeOutline, loftSections, roundPath, smoothPath, sweepOutline } from "../mesh/shapes.ts"
import { PLACING, defineOp, getOp, shapeWith, type Tx } from "../core/ops.ts"
import { type Spec, S, validate } from "../core/schema.ts"
import { type Obj, type Source, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { anchorPoint, placementParams, placementDelta } from "./util.ts"
import { curveObj, guide, pathSpec, trackOf } from "./path.ts"
import { bakeCurve, between } from "../mesh/curve.ts"
import { reparent } from "../core/tree.ts"
import { dyed } from "./paint.ts"
import { hexToLinear, srgbToLinear } from "../tex/color.ts"
import { facing, tracedLoops, tracedProfile } from "../ref/trace.ts"

const common = {
  name: S.str("Nombre del objeto; su id sale de aquí (en minúsculas y sin espacios).", { optional: true }),
  ...placementParams,
  rotate: S.vec3("Rotación en grados [x, y, z].", { default: [0, 0, 0] }),
  parent: S.ref("Objeto padre: el nuevo se moverá con él. `at`, `on` y `rotate` siguen siendo del mundo; sin `at` ni `on` nace en el origen del padre.", { optional: true }),
  material: S.mat("Material que se le asigna.", { optional: true }),
  smooth: S.num("Ángulo de suavizado en grados: 0 facetado, 30 marca las aristas vivas, 180 todo suave (menos los filos, donde dos caras se doblan una sobre otra).", { optional: true, min: 0, max: 180 }),
}

/** Piezas dibujadas con coordenadas propias (un perfil, un camino, unas secciones): `at` lleva su [0, 0, 0], no su centro. */
const drawnParams = {
  ...common,
  at: S.vec3("Punto del mundo donde cae el [0, 0, 0] de la pieza, el de sus propias coordenadas. Con `anchor`, ese punto de su caja.", { optional: true }),
  anchor: S.str('Coloca por la caja en vez de por sus coordenadas: "center", "bottom", "top", "bottom-front"…', { optional: true }),
}

/** Cómo va un camino entre sus puntos. */
const pathParams = {
  bend: S.num("Radio con el que se redondean las esquinas del camino.", { optional: true, min: 0 }),
  curve: S.int("Curva suave que pasa por los puntos: en cuántos tramos se parte cada hueco entre dos.", { optional: true, min: 2, max: 64 }),
  closed: S.bool("Une el final con el principio.", { default: false }),
}

/** `home`: dónde nace si no se dice otro sitio (encima de la curva que sigue). */
function create(tx: Tx, p: Record<string, any>, mesh: PolyMesh, defaultName: string, defaultSmooth: number, drawn = false, home?: Vec3) {
  if (p.material) tx.material(p.material)
  // Con sitio propio nace en el mundo y luego se cuelga, sin moverse; sin él, en el origen del padre
  const parent = p.parent ? tx.obj(p.parent).id : null, own = !!(p.at || p.on || home || (p.anchor && p.anchor !== "center"))
  let o = tx.add({
    name: p.name ?? defaultName,
    mesh,
    ...(home ? { t: home } : {}),
    r: p.rotate,
    parent: own ? null : parent,
    materials: p.material ? [p.material] : [],
    smooth: p.smooth ?? defaultSmooth,
  })
  const delta = drawn && p.at && !p.anchor && !p.on ? v3.sub(p.at as Vec3, home ?? [0, 0, 0]) : placementDelta(tx, worldBox(tx.state, o), p)
  if (delta) o = tx.update(o.id, { t: v3.add(o.t, delta) })
  if (own && parent) reparent(tx, o.id, parent)
  tx.focus(o.id)
  const box = worldBox(tx.state, tx.obj(o.id))
  return { id: o.id, size: rv(boxSize(box)), center: rv(boxCenter(box)), regions: Object.keys(mesh.regionCounts()) }
}

defineOp({
  name: "mesh.box",
  shapes: "center",
  label: "Crear caja",
  summary: "Crea una caja centrada. Regiones: top, bottom, front, back, left, right. Con `segments` nace ya dividida.",
  params: {
    ...common,
    size: S.vec3("Tamaño [x, y, z] en metros.", { default: [1, 1, 1] }),
    segments: S.vec3("Divisiones por eje [x, y, z].", { default: [1, 1, 1] }),
  },
  examples: [{ name: "torso", size: [0.6, 0.35, 0.8], at: [0, 0, 1.2] }, { name: "cabeza", size: 0.3, on: { object: "torso", side: "top", gap: 0.05 } }],
  run: (tx, p) => create(tx, p, prim.box(p.size, p.segments), "caja", 30),
})

defineOp({
  name: "mesh.plane",
  shapes: "center",
  label: "Crear plano",
  summary: "Crea un plano horizontal mirando a +Z. Región: surface. Dale grosor con mesh.solidify.",
  params: {
    ...common,
    size: S.vec2("Tamaño [x, y].", { default: [1, 1] }),
    segments: S.vec2("Divisiones [x, y].", { default: [1, 1] }),
  },
  examples: [{ name: "suelo", size: [10, 10] }],
  run: (tx, p) => create(tx, p, prim.plane(p.size, p.segments), "plano", 30),
})

defineOp({
  name: "mesh.cylinder",
  shapes: "center",
  label: "Crear cilindro",
  summary: "Crea un cilindro a lo largo de Z. Con `radiusTop` sale un tronco de cono (0 = cono). Regiones: side, top, bottom.",
  params: {
    ...common,
    radius: S.num("Radio de la base.", { default: 0.5, min: 0 }),
    radiusTop: S.num("Radio de arriba (por defecto, igual que la base).", { optional: true, min: 0 }),
    height: S.num("Altura.", { default: 1, min: 1e-6 }),
    segments: S.int("Lados alrededor.", { default: 24, min: 3, max: 4096 }),
    rings: S.int("Divisiones a lo alto.", { default: 1, min: 1, max: 1024 }),
    caps: S.enum(["ngon", "fan", "none"], "Tapas: una cara, triángulos al centro o sin tapas.", { default: "ngon" }),
  },
  examples: [{ name: "columna", radius: 0.2, height: 3, anchor: "bottom" }, { name: "punta", radius: 0.1, radiusTop: 0, height: 0.4 }],
  run: (tx, p) => create(tx, p, prim.cylinder(p), "cilindro", 30),
})

defineOp({
  name: "mesh.sphere",
  shapes: "center",
  label: "Crear esfera",
  summary: "Crea una esfera. kind: uv (meridianos), quad (solo quads, la mejor para subdividir y deformar) o ico (triángulos iguales). Región: surface.",
  params: {
    ...common,
    radius: S.num("Radio.", { default: 0.5, min: 1e-6 }),
    kind: S.enum(["uv", "quad", "ico"], "Tipo de topología.", { default: "uv" }),
    segments: S.int("uv: meridianos; quad: divisiones por lado.", { optional: true, min: 2, max: 1024 }),
    rings: S.int("uv: paralelos.", { optional: true, min: 2, max: 1024 }),
    subdivisions: S.int("ico: nivel de subdivisión.", { default: 2, min: 0, max: 6 }),
  },
  examples: [{ name: "cabeza", radius: 0.14, kind: "quad", segments: 6 }],
  run: (tx, p) => {
    const mesh =
      p.kind === "quad" ? prim.quadSphere(p.radius, p.segments ?? 6) : p.kind === "ico" ? prim.icoSphere(p.radius, p.subdivisions) : prim.uvSphere(p.radius, p.segments ?? 32, p.rings ?? 16)
    return create(tx, p, mesh, "esfera", 180)
  },
})

defineOp({
  name: "mesh.torus",
  shapes: "center",
  label: "Crear toro",
  summary: "Crea un toro (anillo) tumbado en el plano XY. Región: surface.",
  params: {
    ...common,
    radius: S.num("Radio del anillo.", { default: 0.5, min: 1e-6 }),
    tube: S.num("Radio del tubo.", { default: 0.15, min: 1e-6 }),
    segments: S.int("Divisiones alrededor del anillo.", { default: 32, min: 3, max: 4096 }),
    sides: S.int("Lados del tubo.", { default: 12, min: 3, max: 256 }),
  },
  examples: [{ name: "anillo", radius: 0.3, tube: 0.04 }],
  run: (tx, p) => create(tx, p, prim.torus(p.radius, p.tube, p.segments, p.sides), "toro", 180),
})

defineOp({
  name: "mesh.capsule",
  shapes: "center",
  label: "Crear cápsula",
  summary: "Crea una cápsula a lo largo de Z (cilindro con extremos redondos). `height` es la altura total. Buena para brazos, piernas y dedos. Regiones: side, top, bottom.",
  params: {
    ...common,
    radius: S.num("Radio.", { default: 0.25, min: 1e-6 }),
    height: S.num("Altura total, extremos incluidos.", { default: 1, min: 1e-6 }),
    segments: S.int("Lados alrededor.", { default: 24, min: 3, max: 256 }),
    rings: S.int("Anillos de cada extremo redondo.", { default: 8, min: 1, max: 128 }),
  },
  examples: [{ name: "antebrazo", radius: 0.05, height: 0.3, rotate: [0, 90, 0] }],
  run: (tx, p) => create(tx, p, prim.capsule(p.radius, p.height, p.segments, p.rings), "capsula", 180),
})

const PROFILE = { profile: S.arr(S.vec2("Punto [radio, altura]."), "Lista de [radio, altura].", { min: 2 }) }
/** Una silueta que también puede ser el contorno de una foto de la escena. */
const drawn = (tx: Tx, def: unknown, path = "outline") => readOutline(def, path, (o, at) => tracedLoops(tx.state, o, at))

/** Una sección sacada de una foto va centrada en su recorrido: la altura que tenía en la foto ahí no significa nada. */
const section = (tx: Tx, def: unknown, path: string) => {
  const regions = drawn(tx, def, path)
  if (!def || typeof def !== "object" || !("photo" in def)) return regions
  const all = regions.flatMap((r) => r.outer), mid = [0, 1].map((c) => { const v = all.map((q) => q[c]); return (v.reduce((a, b) => Math.min(a, b)) + v.reduce((a, b) => Math.max(a, b))) / 2 })
  const moved = <T extends readonly number[]>(l: T[]) => l.map((q) => [q[0] - mid[0], q[1] - mid[1], ...q.slice(2)] as unknown as T)
  return regions.map((r) => ({ ...r, outer: moved(r.outer), holes: r.holes.map(moved) }))
}

defineOp({
  name: "mesh.lathe",
  shapes: "origin",
  label: "Crear por torno",
  summary: "Gira un perfil de puntos [radio, altura] alrededor de Z: copas, botellas, platos, columnas, aros, escudos redondos, porciones. Regiones: surface, top, bottom (y start, end en un corte con `angle`).",
  params: {
    ...drawnParams,
    profile: S.any('Lista de [radio, altura]. Un recipiente con grosor sube por fuera y baja por dentro hasta el eje. Si acaba en el mismo punto donde empieza sale un aro, con su agujero. O { photo: "<cámara con foto>" }: el perfil de lo que hay en la foto, macizo y a su altura; con side: "left" o "right", solo ese lado (si el otro tiene un asa).'),
    segments: S.int("Lados alrededor.", { default: 32, min: 3, max: 4096 }),
    caps: S.bool("Cierra los extremos (y los dos lados del corte, si `angle` no llega a 360).", { default: true }),
    angle: S.num("Grados de giro (360 = completo).", { default: 360, min: 1, max: 360 }),
  },
  examples: [
    { name: "copa", profile: [[0.035, 0], [0.006, 0.006], [0.006, 0.09], [0.04, 0.13], [0.036, 0.2], [0.034, 0.2], [0.038, 0.131], [0, 0.1]], segments: 48 },
    { name: "aro", profile: [[0.024, 0], [0.05, 0], [0.05, 0.02], [0.024, 0.02], [0.024, 0]] },
    { name: "porcion", profile: [[0, 0], [0.12, 0], [0.12, 0.05], [0, 0.05]], angle: 45, segments: 8 },
  ],
  run: (tx, p) => {
    const photo = p.profile && !Array.isArray(p.profile) && p.profile.photo !== undefined
    const profile = photo ? tracedProfile(tx.state, p.profile, "profile", (text) => tx.warnings.push(text)) : validate({ profile: p.profile }, PROFILE).profile
    return create(tx, p, prim.lathe(profile, p.segments, { caps: p.caps, angle: p.angle }), "torno", 60, true)
  },
})

defineOp({
  name: "mesh.tube",
  shapes: "origin",
  label: "Crear tubo",
  summary: "Crea un tubo que sigue un camino de puntos, con radio fijo o uno por punto (0 termina en punta): cuernos, colas, cables, tentáculos, ramas. Regiones: side, start, end.",
  params: {
    ...drawnParams,
    path: pathSpec,
    radius: S.any("Radio: un número, o una lista con un radio por punto.", { default: 0.1 }),
    segments: S.int("Lados alrededor.", { default: 12, min: 3, max: 256 }),
    caps: S.bool("Cierra los extremos.", { default: true }),
    ...pathParams,
  },
  examples: [{ name: "asa", path: [[-0.05, 0, 0], [-0.05, 0.03, 0], [0.05, 0.03, 0], [0.05, 0, 0]], radius: 0.005, bend: 0.012 }, { name: "cuerno", path: [[0, 0, 0], [0.05, 0, 0.1], [0.15, 0, 0.16], [0.26, 0, 0.14]], radius: [0.04, 0.032, 0.02, 0] }, { name: "cable", path: { curve: "riel" }, radius: 0.004 }],
  run: (tx, p, given) => {
    const g = guide(tx, p, given), many = g ? g.walk.marks.length : p.path.length
    const r = p.radius
    const okList = Array.isArray(r) && r.length === many && r.every((n: unknown) => typeof n === "number" && n >= 0)
    if (!(typeof r === "number" && r > 0) && !okList)
      throw new KultureError("bad_params", "`radius` debe ser un número positivo o una lista con un radio por punto del camino.", {
        path: "radius",
        received: r,
        hint: `El camino tiene ${many} puntos, así que la lista necesita ${many} radios.`,
      })
    if (g) {
      const { walk: w, home } = g
      if (typeof r === "number") return create(tx, p, sweepOutline(readOutline({ circle: r, segments: p.segments }), w.route.points as Vec3[], { closed: w.closed, ups: trackOf(w).ups, caps: p.caps }), "tubo", 60, true, home)
      if (w.closed) throw new KultureError("bad_params", `"${g.id}" es cerrada: lleva un radio único.`, { path: "radius" })
      const size = between(w.marks, r, w.route.smooth)
      return create(tx, p, prim.tube(w.route.points as Vec3[], w.along.map((s) => Math.max(0, size(s))), p.segments, { caps: p.caps }), "tubo", 180, true, home)
    }
    for (let i = 1; i < p.path.length; i++)
      if (v3.dist(p.path[i], p.path[i - 1]) < 1e-9)
        throw new KultureError("bad_params", `Los puntos ${i - 1} y ${i} del camino son el mismo.`, { path: `path[${i}]` })
    if (typeof r === "number") return create(tx, p, sweepOutline(readOutline({ circle: r, segments: p.segments }), route(p), { closed: p.closed, caps: p.caps }), "tubo", 60, true)
    if (p.bend || p.closed)
      throw new KultureError("bad_params", "`bend` y `closed` van con un radio único.", { path: "radius", hint: "Con un radio por punto, usa curve, o mesh.sweep con scale: [inicio, …, fin]." })
    if (!p.curve) return create(tx, p, prim.tube(p.path, r, p.segments, { caps: p.caps }), "tubo", 180, true)
    // El radio se suaviza igual que el camino
    const path = smoothPath(p.path, p.curve), radii = smoothPath(r.map((v: number) => [v, 0, 0] as Vec3), p.curve).map((v) => Math.max(0, v[0]))
    return create(tx, p, prim.tube(path, radii, p.segments, { caps: p.caps }), "tubo", 180, true)
  },
})

const pathOf = (p: Record<string, any>, what = "path") => {
  for (let i = p.closed ? 0 : 1; i < p[what].length; i++) {
    const j = (i + p[what].length - 1) % p[what].length
    if (v3.dist(p[what][i], p[what][j]) < 1e-9) throw new KultureError("bad_params", `Los puntos ${j} y ${i} del camino son el mismo.`, { path: `${what}[${i}]`, hint: p.closed ? "Un camino cerrado no repite el primer punto al final." : undefined })
  }
}

defineOp({
  name: "mesh.shape",
  shapes: "origin",
  label: "Crear silueta con grosor",
  summary: "Da grosor a una silueta plana (con agujeros si hace falta) a lo largo de Z: placas, engranajes, celosías, logotipos, escudos, piezas recortadas. `bevel` redondea el canto. Con rotate: [90, 0, 0] queda de pie mirando al frente. Si la silueta es la de una foto, { photo: \"<cámara>\" }, sale ya de pie, a su tamaño y donde está en ella. Regiones: top, bottom, side, hole, bevel.",
  params: {
    ...drawnParams,
    outline: S.any(`Silueta: ${OUTLINE_HELP}.`),
    depth: S.num("Grosor en metros, la mitad a cada lado de su plano (0 = lámina que mira a +Z, región surface).", { default: 0.02, min: 0 }),
    bevel: S.num("Radio del canto redondeado.", { default: 0, min: 0 }),
    segments: S.int("Divisiones del canto.", { default: 3, min: 1, max: 32 }),
  },
  examples: [{ name: "placa", outline: { rect: [0.2, 0.08], radius: 0.01, holes: [{ circle: 0.004, at: [-0.09, 0] }, { circle: 0.004, at: [0.09, 0] }] }, depth: 0.004, bevel: 0.0006 }, { name: "estrella", outline: { star: 5, radius: 0.1, inner: 0.045 }, depth: 0.02, rotate: [90, 0, 0] }],
  run: (tx, p, given) => {
    const photo = p.outline && !Array.isArray(p.outline) && p.outline.photo !== undefined
    if (!photo || given.has("rotate")) return solid(tx, p, "silueta", true)
    const { rotate, tilted, camera } = facing(tx.state, p.outline, "outline")
    if (tilted) tx.warnings.push(`La foto de «${camera}» no es un alzado: el contorno es la silueta vista desde ahí, no la forma de la pieza de frente.`)
    return solid(tx, { ...p, rotate }, "silueta", true)
  },
})

defineOp({
  name: "mesh.text",
  shapes: "center",
  label: "Crear texto",
  summary: "Letras con volumen: rótulos, etiquetas, números, grabados (réstalas con mesh.boolean). `size` es la altura de una mayúscula. Nace tumbado mirando a +Z; con rotate: [90, 0, 0] queda de pie mirando al frente. Usa las fuentes del equipo y las que haya en proyectos/fuentes/. Regiones: top, bottom, side, hole, bevel.",
  params: {
    ...common,
    text: S.str("Texto; \\n cambia de línea."),
    size: S.num("Altura de una mayúscula, en metros.", { default: 0.1, min: 1e-5 }),
    depth: S.num("Grosor en metros (0 = lámina).", { default: 0.01, min: 0 }),
    font: S.str('Fuente por su nombre: "arial bold", "georgia", "impact", "consolas"…', { optional: true }),
    bevel: S.num("Radio del canto redondeado.", { default: 0, min: 0 }),
    segments: S.int("Divisiones del canto.", { default: 2, min: 1, max: 16 }),
    align: S.enum(["left", "center", "right"], "Alineación de las líneas.", { default: "center" }),
    spacing: S.num("Separación extra entre letras, en partes de su ancho.", { default: 0, min: -0.5, max: 5 }),
    lineHeight: S.num("Distancia entre líneas, en alturas de mayúscula.", { default: 1.7, min: 0.5, max: 10 }),
    steps: S.int("Tramos por curva.", { default: 8, min: 1, max: 32 }),
  },
  examples: [{ name: "rotulo", text: "CAFÉ", size: 0.2, depth: 0.03, font: "georgia bold", bevel: 0.003, rotate: [90, 0, 0], at: [0, 0, 2] }],
  run: (tx, p) => {
    const { text, size, font, align, spacing, lineHeight, steps } = p
    return solid(tx, { ...p, name: p.name ?? text.trim().slice(0, 24), outline: { text, size, ...(font ? { font } : {}), align, spacing, lineHeight, steps } }, "texto")
  },
})

/** Silueta con grosor, con aviso si el canto pedido no cabía en algún trazo. */
function solid(tx: Tx, p: Record<string, any>, name: string, kept = false) {
  const { mesh, reduced, torn } = extrudeOutline(drawn(tx, p.outline), p.depth, { bevel: p.bevel, segments: p.segments })
  if (torn) tx.warnings.push("La silueta no se puede cerrar: sus agujeros se pisan entre sí o se salen. Quedan huecos en las tapas.")
  if (reduced !== null) tx.warnings.push(`El canto de ${sig(p.bevel)} m no cabe en los trazos más finos: ahí se queda en ${reduced.toPrecision(2)} m.`)
  return create(tx, p, mesh, name, 30, kept)
}

defineOp({
  name: "mesh.sweep",
  shapes: "origin",
  label: "Crear barrido",
  summary: "Un perfil que recorre un camino, con las esquinas a inglete: marcos, zócalos, molduras, cornisas, barandillas, raíles, bandejas, tiradores, cables planos. En el perfil, X es la derecha de quien avanza e Y es arriba. Regiones: side, hole, start, end.",
  params: {
    ...drawnParams,
    profile: S.any(`Perfil: ${OUTLINE_HELP}.`),
    path: pathSpec,
    ...pathParams,
    up: S.vec3("Hacia dónde queda la Y del perfil.", { default: [0, 0, 1] }),
    scale: S.any("Escala del perfil: un número, o una lista que se reparte de principio a fin ([1, 0.2] se afina; 0 acaba en punta).", { default: 1 }),
    twist: S.num("Grados que gira el perfil sobre sí mismo de principio a fin.", { default: 0 }),
    steps: S.int("Tramos del camino, si no te valen los que salen solos: con `twist`, uno cada 3 grados. Menos, menos caras.", { optional: true, min: 1, max: 4000 }),
    caps: S.bool("Cierra los extremos.", { default: true }),
  },
  examples: [
    { name: "marco", profile: [[0, 0], [0.04, 0], [0.04, 0.012], [0.025, 0.02], [0, 0.014]], path: [[-0.3, -0.2, 0], [-0.3, 0.2, 0], [0.3, 0.2, 0], [0.3, -0.2, 0]], closed: true, rotate: [90, 0, 0] },
    { name: "barandilla", profile: { rect: [0.05, 0.03], radius: 0.01 }, path: [[0, 0, 0.9], [0, 1, 0.9], [0, 3, 2.4], [0, 4, 2.4]], bend: 0.15 },
    { name: "rail", profile: { rect: [0.03, 0.05], at: [0.4, 0] }, path: { curve: "via" } },
  ],
  run: (tx, p, given) => {
    const g = guide(tx, p, given)
    if (g) p.closed = g.walk.closed
    else pathOf(p)
    const list = Array.isArray(p.scale) ? p.scale : [p.scale]
    if (!list.length || !list.every((s: unknown) => typeof s === "number" && s >= 0) || (p.closed && list.length > 1))
      throw new KultureError("bad_params", p.closed && list.length > 1 ? "Un camino cerrado lleva una sola escala." : "`scale` es un número positivo o una lista de ellos.", { path: "scale", received: p.scale })
    const scale = (t: number) => {
      const x = t * (list.length - 1), i = Math.min(list.length - 2, Math.floor(x))
      return list.length < 2 ? list[0] : list[i] + (list[i + 1] - list[i]) * (x - i)
    }
    // Entre dos escalas distintas hacen falta tramos intermedios
    const steps = p.steps !== undefined ? p.steps : list.length > 2 || p.twist ? Math.max(list.length * 8, Math.ceil(Math.abs(p.twist) / 3)) : 0, form = { closed: p.closed, up: p.up, twist: p.twist, scale, caps: p.caps }
    if (g) {
      const track = trackOf(g.walk, steps)
      return create(tx, p, sweepOutline(section(tx, p.profile, "profile"), track.path, { ...form, ...(given.has("up") ? {} : { ups: track.ups }) }), "barrido", 30, true, g.home)
    }
    const path = route(p)
    return create(tx, p, sweepOutline(section(tx, p.profile, "profile"), steps ? spread(path, steps, p.closed) : path, form), "barrido", 30, true)
  },
})

/** El camino con sus curvas: esquinas redondeadas o curva suave por los puntos. */
const route = (p: Record<string, any>): Vec3[] => {
  pathOf(p)
  if (p.closed && p.path.length < 3) throw new KultureError("bad_params", "Un camino cerrado necesita al menos 3 puntos.", { path: "path" })
  if (p.bend && p.curve) throw new KultureError("bad_params", "Usa `bend` (esquinas en arco) o `curve` (curva por los puntos), no los dos.", { path: "bend" })
  return p.bend ? roundPath(p.path, p.bend, p.closed) : p.curve ? smoothPath(p.path, p.curve, p.closed) : p.path
}
/** Parte los tramos largos para que el camino tenga al menos `n`, sin mover sus puntos. */
function spread(path: Vec3[], n: number, closed: boolean): Vec3[] {
  const m = path.length, segs = closed ? m : m - 1, len = Array.from({ length: segs }, (_, i) => v3.dist(path[i], path[(i + 1) % m])), total = len.reduce((a, b) => a + b, 0)
  const out: Vec3[] = []
  for (let i = 0; i < segs; i++) {
    const k = Math.max(1, Math.round((len[i] / total) * n))
    for (let j = 0; j < k; j++) out.push(v3.lerp(path[i], path[(i + 1) % m], j / k))
  }
  if (!closed) out.push(path[m - 1])
  return out
}

defineOp({
  name: "mesh.loft",
  shapes: "origin",
  label: "Crear por secciones",
  summary: "Une secciones distintas con una piel continua: patas torneadas o curvas, botellas cuadradas, mangos, cascos, carrocerías, jarrones, asientos. Cada sección es una silueta con su altura (o punto), giro y escala. Regiones: side, start, end.",
  params: {
    ...drawnParams,
    sections: S.arr(
      S.obj({
        outline: S.any("Silueta de la sección (sin agujeros). Si falta, la de la sección anterior.", { optional: true }),
        at: S.any("Altura z, o punto [x, y, z] de su centro.", { default: 0 }),
        scale: S.any("Escala: un número, o [x, y]. 0 acaba en punta.", { default: 1 }),
        rotate: S.vec3("Inclinación en grados [x, y, z].", { default: [0, 0, 0] }),
      }, "Sección: { outline, at, scale, rotate }."),
      "Secciones en orden.", { min: 2 }),
    segments: S.int("Puntos alrededor. Si todas las siluetas traen justo ese número de puntos, se unen uno a uno, sin repartirlos: es lo que pide un canto fino calculado (una cuchara, una hoja).", { default: 48, min: 3, max: 4096 }),
    steps: S.int("Tramos entre secciones: 1 las une con rectas; más, con una curva suave.", { default: 6, min: 1, max: 64 }),
    caps: S.bool("Cierra los extremos.", { default: true }),
    closed: S.bool("Une la última sección con la primera (anillos, asas cerradas).", { default: false }),
  },
  examples: [{ name: "pata", sections: [{ outline: { circle: 0.02 }, at: 0 }, { at: [0.01, 0, 0.05], scale: 0.7 }, { at: [0, 0, 0.3], scale: 1.3 }, { outline: { rect: [0.06, 0.06], radius: 0.006 }, at: 0.42 }] }],
  run: (tx, p) => {
    let last: Section["outline"] | null = null
    const sections = p.sections.map((s: Record<string, any>, i: number): Section => {
      const path = `sections[${i}]`
      if (s.outline !== undefined) {
        const r = section(tx, s.outline, `${path}.outline`)
        if (r.length !== 1 || r[0].holes.length) throw new KultureError("bad_params", "Una sección es un solo contorno sin agujeros.", { path: `${path}.outline`, hint: "Para una pieza hueca, quita la tapa y usa mesh.solidify, o resta otra pieza con mesh.boolean." })
        last = r[0].outer
      }
      if (!last) throw new KultureError("bad_params", "La primera sección necesita `outline`.", { path: `${path}.outline`, hint: `Una silueta es ${OUTLINE_HELP}.` })
      const at = typeof s.at === "number" ? [0, 0, s.at] : s.at, scale = typeof s.scale === "number" ? [s.scale, s.scale] : s.scale
      const numbers = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x))
      if (!numbers(at, 3)) throw new KultureError("bad_params", "`at` es una altura o un punto [x, y, z].", { path: `${path}.at`, received: s.at })
      if (!numbers(scale, 2) || scale.some((x: number) => x < 0)) throw new KultureError("bad_params", "`scale` es un número o [x, y], de 0 en adelante.", { path: `${path}.scale`, received: s.scale })
      return { outline: last, at, rotate: s.rotate, scale: scale as [number, number] }
    })
    // Pedía unirlas punto a punto, pero a una le sobraba alguno: se repartirían todas otra vez, y los cantos finos saldrían a escalones sin saber por qué
    const wanted = (s: Record<string, any>): boolean => Array.isArray(s.outline) && s.outline.length === p.segments, short = sections.findIndex((s: Section) => s.outline.length !== p.segments)
    if (short >= 0 && p.sections.filter(wanted).length > 1 && wanted(p.sections[short])) {
      const o = p.sections[short].outline as number[][], n = o.length, twin = o.findIndex((q, i) => Math.hypot(q[0] - o[(i + 1) % n][0], q[1] - o[(i + 1) % n][1]) < 1e-9)
      tx.warnings.push(`sections[${short}]: ${twin < 0 ? "hay puntos que sobran" : `los puntos ${twin} y ${(twin + 1) % n} son el mismo`}, y al quitarlos se queda en ${sections[short].outline.length}. Ya no se unen uno a uno: todas las siluetas se han repartido de nuevo. Sepáralos una cienmilésima.`)
    }
    const mesh = loftSections(sections, p as Parameters<typeof loftSections>[1])
    let bad = 0
    for (let f = 0; f < mesh.nf; f++) if (mesh.faceSize(f) === 4 && foldedFace(mesh, f)) bad++
    if (bad) tx.warnings.push(`mesh.loft: ${bad} caras salen dobladas, porque unas secciones se parecen poco a las siguientes. Pon entre ellas una sección intermedia o sube \`steps\` y \`segments\`.`)
    return create(tx, p, mesh, "secciones", 40, true)
  },
})

// ------------------------------------------------------------------ punto a punto

/** Lo más que puede traer una malla escrita a mano. */
const MOST_POINTS = 1_600_000
/** Las UV de una malla hecha por filas: U a lo largo de la fila y V de fila en fila. La que se cierra llega al final entera (de 0,9 a 1, no de 0,9 a 0). */
function alongRows(mesh: PolyMesh, at: readonly number[][], cells: readonly [number, number][], p: Record<string, any>): Float32Array {
  const times = p.uv === true ? [1, 1] : p.uv
  if (!Array.isArray(times) || times.length !== 2 || !times.every((v) => typeof v === "number" && Number.isFinite(v) && v !== 0)) throw new KultureError("bad_params", "`uv` es true o [veces en U, veces en V].", { path: "uv", example: { op: "mesh.build", name: "cinta", rows: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]], uv: [4, 1] } })
  const m = at.length, n = at[0].length, wide = p.loop ? n : n - 1, long = p.ring ? m : m - 1, out = new Float32Array(mesh.FV.length * 2)
  for (let f = 0; f < mesh.nf; f++) {
    const cell = cells[f]
    for (let c = mesh.FO[f]; c < mesh.FO[f + 1]; c++) {
      // Las tapas no son de ninguna fila: se quedan en el borde que tapan
      if (!cell) { out[c * 2 + 1] = mesh.regions[mesh.FR[f]] === "end" ? times[1] : 0; continue }
      const [i, j] = cell, i1 = (i + 1) % m, j1 = (j + 1) % n, v = mesh.FV[c], low = at[i][j] === v || at[i][j1] === v, row = low ? at[i] : at[i1], pole = row[j] === row[j1]
      out[c * 2] = ((j + (pole ? 0.5 : row[j] === v ? 0 : 1)) / wide) * times[0]
      out[c * 2 + 1] = ((i + (low ? 0 : 1)) / long) * times[1]
    }
  }
  return out
}
const isSpot = (p: unknown): p is Vec3 => Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v))
defineOp({
  name: "mesh.build",
  label: "Crear punto a punto",
  summary: "Hace una malla con los puntos que le des, calculados en un guion: por filas (`rows`: una lista de filas con los mismos puntos, y cada una se cose a la siguiente), o con `points` y `faces`, qué puntos forman cada cara. Para lo que no sale de una figura: una superficie matemática, una placa curva, una hélice, un terreno de datos. Regiones: con filas, side, start y end; con caras, las de `regions`.",
  params: {
    ...drawnParams,
    rows: S.any("Filas de puntos [x, y, z], todas igual de largas. Una con todos sus puntos en el mismo sitio es un polo (la punta de una esfera).", { optional: true }),
    loop: S.bool("rows: cada fila se cierra sobre sí misma (un tubo).", { default: false }),
    ring: S.bool("rows: la última fila se cose a la primera (un aro).", { default: false }),
    caps: S.bool("rows con `loop`: tapa los dos extremos.", { default: false }),
    uv: S.any("rows: con UV que siguen las filas: a lo largo de cada una va U y de la primera a la última, V, de 0 a 1. true, o [cuántas veces se repite en U, en V]. Una imagen corre así por un tubo, un aro o una hélice (energía, agua, una cinta), sin costuras si casa de lado a lado.", { optional: true }),
    points: S.any("Los puntos, [[x, y, z], …].", { optional: true }),
    faces: S.any("Las caras: qué puntos las forman, por su número desde 0. Al contrario de las agujas del reloj vistas desde fuera; las que no cuadren se giran.", { optional: true }),
    regions: S.any("faces: nombre de región y sus caras, { tapa: [0, 1] }.", { optional: true }),
    colors: S.any("points: un color por punto, \"#rrggbb\" o [r, g, b] de 0 a 1 como se ven, en el mismo orden: una hierba más clara en la punta, un terreno pintado con una cuenta. Queda como lo que pinta mesh.paint.", { optional: true }),
  },
  examples: [{ name: "placa", rows: [[[0, 0, 0], [0.5, 0, 0.1], [1, 0, 0]], [[0, 0.5, 0], [0.5, 0.5, 0.15], [1, 0.5, 0]]] }, { name: "piramide", points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0.5, 0.5, 0.8]], faces: [[3, 2, 1, 0], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], regions: { base: [0] } }],
  run(tx, p) {
    const bad = (message: string, path: string, hint?: string): never => { throw new KultureError("bad_params", message, { path, ...(hint ? { hint } : {}), example: { op: "mesh.build", name: "placa", rows: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0.2]]] } }) }
    if ((p.rows === undefined) === (p.points === undefined && p.faces === undefined)) bad("Da `rows`, o `points` con `faces`.", "rows")
    let dye: Float32Array | null = null
    const laid: { at: number[][]; cells: [number, number][] } = { at: [], cells: [] }, b = new MeshBuilder(), spots = (list: unknown, path: string): Vec3[] => {
      if (!Array.isArray(list)) return bad(`\`${path}\` es una lista de puntos [x, y, z].`, path)
      const i = list.findIndex((q) => !isSpot(q))
      return i < 0 ? (list as Vec3[]) : bad(`\`${path}[${i}]\` no es un punto [x, y, z]: ${JSON.stringify(list[i])?.slice(0, 60)}.`, `${path}[${i}]`)
    }
    if (p.rows !== undefined) {
      for (const k of ["faces", "regions", "colors"]) if (p[k] !== undefined) bad(`\`${k}\` va con \`points\`: con filas, las caras salen solas.`, k)
      if (!Array.isArray(p.rows) || p.rows.length < 2) bad("Hacen falta dos filas o más.", "rows")
      const rows = (p.rows as unknown[]).map((r, i) => spots(r, `rows[${i}]`)), n = rows[0].length, m = rows.length, odd = rows.findIndex((r) => r.length !== n)
      if (odd >= 0) bad(`La fila ${odd} tiene ${rows[odd].length} puntos y la primera ${n}: tienen que ser los mismos.`, `rows[${odd}]`)
      if (n < (p.loop ? 3 : 2)) bad(`Cada fila necesita ${p.loop ? "tres puntos o más para cerrarse" : "dos puntos o más"}.`, "rows[0]")
      if (p.ring && m < 3) bad("Para coser la última fila a la primera hacen falta tres.", "ring")
      if (p.caps && (!p.loop || p.ring)) bad("`caps` tapa los extremos de un tubo: va con `loop` y sin `ring`.", "caps")
      if (n * m > MOST_POINTS) throw new KultureError("too_heavy", `Son ${n * m} puntos (máximo ${MOST_POINTS}).`, { path: "rows" })
      // Una fila con todos sus puntos en el mismo sitio es un polo: un solo vértice, y ahí ya está cerrada
      const pole = rows.map((r) => r.every((q) => v3.dist(q, r[0]) < 1e-9)), at = rows.map((r, i) => { const first = b.vertex(r[0]); return pole[i] ? r.map(() => first) : [first, ...r.slice(1).map((q) => b.vertex(q))] })
      for (let i = 0; i < (p.ring ? m : m - 1); i++) for (let j = 0; j < (p.loop ? n : n - 1); j++) {
        const i1 = (i + 1) % m, j1 = (j + 1) % n, face = [...new Set([at[i][j], at[i][j1], at[i1][j1], at[i1][j]])]
        if (face.length > 2) { b.face(face, "side"); laid.cells.push([i, j]) }
      }
      laid.at = at
      if (p.caps && !pole[0]) b.face(at[0].toReversed(), "start")
      if (p.caps && !pole[m - 1]) b.face(at[m - 1], "end")
    } else {
      for (const k of ["loop", "ring", "caps", "uv"]) if (p[k]) bad(`\`${k}\` va con \`rows\`.`, k)
      const pts = spots(p.points, "points"), faces = p.faces as unknown[], named = new Map<number, string>()
      if (pts.length > MOST_POINTS) throw new KultureError("too_heavy", `Son ${pts.length} puntos (máximo ${MOST_POINTS}).`, { path: "points" })
      if (!Array.isArray(faces) || !faces.length) bad("Falta `faces`: qué puntos forman cada cara.", "faces")
      if (p.regions !== undefined && (typeof p.regions !== "object" || p.regions === null || Array.isArray(p.regions))) bad("`regions` es { nombre: [caras] }.", "regions")
      for (const [name, list] of Object.entries((p.regions ?? {}) as Record<string, unknown>)) {
        if (!Array.isArray(list) || !list.every((f) => Number.isInteger(f) && f >= 0 && f < faces.length)) bad(`\`regions.${name}\` son números de cara, de 0 a ${faces.length - 1}.`, `regions.${name}`)
        for (const f of list as number[]) named.set(f, name)
      }
      for (const q of pts) b.vertex(q)
      if (p.colors !== undefined) {
        const list = p.colors as unknown[]
        if (!Array.isArray(list) || list.length !== pts.length) bad(`\`colors\` es un color por punto: ${pts.length}, y hay ${Array.isArray(list) ? list.length : 0}.`, "colors")
        dye = new Float32Array(pts.length * 4)
        const known = new Map<string, Vec3>()
        list.forEach((c, i) => {
          let q: ArrayLike<number> | undefined = typeof c === "string" ? known.get(c) : undefined
          if (typeof c === "string" && !q) {
            if (!/^#[0-9a-f]{6}$/i.test(c)) bad(`\`colors[${i}]\` no es un color: ${c.slice(0, 30)}.`, `colors[${i}]`)
            hexToLinear(c, (q = [0, 0, 0]) as number[])
            known.set(c, q as unknown as Vec3)
          } else if (!q) q = isSpot(c) ? c.map((x) => srgbToLinear(Math.max(0, Math.min(1, x)))) : bad(`\`colors[${i}]\` no es un color: "#rrggbb" o [r, g, b].`, `colors[${i}]`)
          dye!.set([q![0], q![1], q![2], 1], i * 4)
        })
      }
      faces.forEach((f, i) => {
        if (!Array.isArray(f) || f.length < 3 || !f.every((v) => Number.isInteger(v) && v >= 0 && v < pts.length) || new Set(f).size !== f.length) bad(`La cara ${i} no vale: ${JSON.stringify(f)?.slice(0, 80)}.`, `faces[${i}]`, `Tres puntos distintos o más, por su número: de 0 a ${pts.length - 1}.`)
        b.face(f as number[], named.get(i) ?? "")
      })
    }
    const drawn = b.build(), { mesh, turned, twisted } = agreeSides(drawn)
    let open = 0, crowded = 0
    for (const [, on] of mesh.edges()) { if (on.length === 1) open++; else if (on.length > 2) crowded++ }
    if (twisted) tx.warnings.push("mesh.build: es una superficie de una sola cara, como una cinta de Möbius: por un lado se verá del revés en `look` y no vale para booleanas.")
    if (crowded) tx.warnings.push(`mesh.build: ${crowded} aristas son de más de dos caras: no habrá un dentro y un fuera claros, y las booleanas pueden fallar.`)
    const made = create(tx, p, mesh, "malla", 40, true)
    if (dye && mesh.nv * 4 === dye.length) dyed(tx, made.id, dye)
    if (p.uv) tx.update(made.id, { uv: { data: alongRows(mesh, laid.at, laid.cells, p), mesh } })
    return { ...made, verts: mesh.nv, faces: mesh.nf, closed: !open && !crowded, ...(turned ? { turned: `${turned} caras miraban al revés que sus vecinas o hacia dentro: se les ha dado la vuelta.` } : {}) }
  },
})

// ------------------------------------------------------------------ y rehacerlas con otras medidas

/** Con qué se hizo una figura. Si no lo recuerda, se explica por qué. */
function sourceOf(o: Obj): Source {
  if (o.source) return o.source
  if (o.clay) throw new KultureError("unsupported", `"${o.id}" es de arcilla: se cambian sus piezas.`, { hint: "clay.update { target, piece, … }." })
  throw new KultureError("unsupported", o.mesh ? `"${o.id}" no se hizo con medidas (es una malla importada, unida, cortada o hecha de otra forma): no hay nada que rehacer.` : `"${o.id}" es un objeto de tipo ${o.kind}, no una malla.`, { hint: "Cambia su tamaño con object.transform { scale }, o edítala con mesh.*." })
}
/** Los parámetros que dan forma a una figura, para cambiar los que se quiera. */
const measures = (op: string): Record<string, Spec> => Object.fromEntries(Object.entries(getOp(op).params).filter(([k]) => !PLACING.includes(k)).map(([k, s]) => [k, { ...s, optional: true, default: undefined }]))

defineOp({
  name: "mesh.remake",
  label: "Cambiar medidas",
  summary:
    "Rehace una figura cambiando las medidas con las que se creó, solo las que digas: el radio de una pata, la altura de un cilindro, el texto de un rótulo, el perfil de una moldura. Se queda en su sitio, con su material, sus modificadores y lo que cuelgue de ella. ask { what: 'object' } dice en `made` con qué se hizo.",
  params: {
    target: S.ref("Figura creada con mesh.box, mesh.cylinder, mesh.lathe, mesh.sweep… Lleva los mismos parámetros que la operación con la que se hizo."),
    keep: S.str('Qué punto suyo no se mueve: "bottom", "center", "top-left"… u "origin". Por defecto, el que se usó al colocarla (`anchor`, o el lado que se apoya si fue con `on`); si no, su centro.', { optional: true }),
    force: S.bool("Rehacerla aunque después se haya editado a mano: lo editado se pierde.", { default: false }),
  },
  more: (tx, raw) => { const o = typeof raw.target === "string" ? tx.objects.get(raw.target) : undefined; return o ? measures(sourceOf(o).op) : {} },
  examples: [{ target: "pata", radius: 0.02 }, { target: "columna", height: 3.2, keep: "bottom" }, { target: "rotulo", text: "Abierto" }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target), from = sourceOf(o), own = Object.keys(measures(from.op)), changed = own.filter((k) => given.has(k))
    if (!changed.length) throw new KultureError("bad_params", "Di qué medida cambia.", { hint: `Se hizo con ${from.op}, que lleva: ${own.join(", ")}.`, received: from.params })
    if (from.edited && !p.force) throw new KultureError("edited", `"${o.id}" se ha editado a mano después de crearla con ${from.op}: al rehacerla se perdería.`, { hint: "Con force: true se rehace igual. Para que los cambios sobrevivan, hazlos con modificadores (modifier.add): bevel, extrude, inset, slice, boolean…" })
    const params = { ...from.params, ...Object.fromEntries(changed.map((k) => [k, p[k]])) }, rail = (params.path as { curve?: unknown } | undefined)?.curve
    let guide = typeof rail === "string" ? from.guide : undefined
    if (typeof rail === "string" && guide?.id !== rail) {
      // Por otra curva: encima de ella, como si se acabara de hacer
      const c = curveObj(tx, params.path, "path"), world = worldMatrix(tx.state, c), at = worldMatrix(tx.state, o)
      guide = { id: c.id, curve: c.curve, matrix: m4.mul(m4.invert(at), world), world, own: at }
    }
    const { mesh } = shapeWith(tx, from.op, params, guide && { id: guide.id, curve: bakeCurve(guide.curve, guide.matrix) }), hold = p.keep ?? from.hold
    // El punto que no se mueve: lo que cambie de sitio en la malla se le quita al objeto
    const shift = hold === "origin" ? [0, 0, 0] as Vec3 : v3.sub(anchorPoint(o.mesh.bbox(), hold), anchorPoint(mesh.bbox(), hold)), t = v3.add(o.t, m4.dir(m4.compose([0, 0, 0], o.r, o.s), shift))
    const n = tx.update(o.id, { mesh, t, source: { op: from.op, params, hold, ...(guide ? { guide } : {}) }, ...(from.edited ? { materials: o.materials.slice(0, 1) } : {}) }), box = worldBox(tx.state, n)
    tx.focus(o.id)
    return { id: o.id, made: { op: from.op, ...params }, size: rv(boxSize(box)), center: rv(boxCenter(box)), regions: Object.keys(mesh.regionCounts()) }
  },
})
