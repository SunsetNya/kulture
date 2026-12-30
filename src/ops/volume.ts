// Lo que flota en el aire: la niebla de la escena y los objetos de humo, vapor, nube, polvo o fuego. Se piden por lo
// que se ve («hasta dónde se ve», «cuánto tapa»), no por densidades, que a ciegas no se aciertan.

import { type Vec3, boxCenter, boxSize, boxValid, m4, r3, rv, sig } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S, normalizeColor } from "../core/schema.ts"
import { type Obj, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { DEFAULT_AERIAL, DEFAULT_DRIFT, DEFAULT_FOG, type AerialDef, type DriftDef, type FogDef, type VolumeDef, type VolumeShape } from "../core/scene.ts"
import { LOOKS, SHAPES, bakeVolume } from "../volume/recipe.ts"
import { bodyFrom } from "../volume/body.ts"

const volumeObj = (tx: Tx, id: string): Obj & { volume: VolumeDef } => {
  const o = tx.obj(id)
  if (!o.volume) {
    const ids = [...tx.objects.values()].filter((x) => x.volume).map((x) => x.id)
    throw new KultureError("wrong_kind", `"${o.id}" no es humo ni nada que flote.`, { hint: `Volúmenes: ${ids.join(", ") || "(ninguno; créalo con volume.create)"}.` })
  }
  return o as Obj & { volume: VolumeDef }
}

/** Lo que solo cambia cómo se ve. Lo lleva también lo simulado (gas.ts). */
export const colorProps = {
  opacity: S.num("Cuánto tapa mirado de frente en su parte espesa: 0.2 velo, 0.6 humo, 0.9999 nube. No cambia al escalar.", { optional: true, min: 0, max: 0.99999 }),
  color: S.color("Color de lo que flota. Blanco no se come nada de luz; gris oscuro, humo de aceite.", { optional: true }),
  forward: S.num("Cuánto sigue la luz de frente: 0 igual a todos lados, 0.6 brilla mucho a contraluz.", { optional: true, min: -0.8, max: 0.9 }),
  glow: S.any('Luz propia, como el fuego: su fuerza (12 una llama) o { color, edge, strength, reach }: color del corazón y de los bordes, y cuántas veces más alumbra alrededor de lo que se ve brillar (25 en el fuego; 1 = lo físico, y la llama sale quemada). null = ninguna.', { optional: true, nullable: true }),
}
const props = {
  size: S.vec3("Caja que ocupa [ancho, fondo, alto] en metros.", { optional: true }),
  height: S.num("En vez de `size`: solo el alto en metros; lo demás, en proporción.", { optional: true, min: 1e-3 }),
  opacity: colorProps.opacity, color: colorProps.color,
  billow: S.num("Cuánto se deshilacha: 0 forma lisa, 0.5 bollos, 0.9 jirones.", { optional: true, min: 0, max: 1 }),
  grain: S.num("Lo que miden los remolinos grandes, en metros.", { optional: true, min: 1e-4 }),
  soft: S.num("Borde: 0 definido (nube de algodón), 1 difuso (bruma).", { optional: true, min: 0, max: 1 }),
  seed: S.int("Otra figura con la misma receta.", { optional: true, min: 0, max: 1_000_000 }),
  forward: colorProps.forward,
  flow: S.any("Cómo se mueve en un vídeo: true (de fábrica: el humo sube, la llama baila), false (quieto), lo que sube en metros por segundo, o { speed, wind: [x, y], start, end }: el viento en metros por segundo, y de qué segundo a cuál sale humo.", { optional: true, nullable: true }),
  detail: S.int("Celdas en su lado mayor (96 por defecto; 160 para verla de cerca).", { optional: true, min: 16, max: 256 }),
  glow: colorProps.glow,
}

export function glowOf(v: unknown, old: VolumeDef["glow"]): VolumeDef["glow"] {
  if (v === undefined) return old
  if (v === null || v === false || v === 0) return null
  const base = old ?? LOOKS.fire.glow!, fail = (): never => {
    throw new KultureError("bad_params", "`glow` es la fuerza de la luz o { color, edge, strength, reach }.", { path: "glow", received: v, example: { glow: { color: "#ffa336", edge: "#ff3000", strength: 12 } } })
  }
  if (typeof v === "number") return Number.isFinite(v) && v > 0 && v <= 1e4 ? { ...base, strength: v } : fail()
  if (typeof v !== "object" || Array.isArray(v)) return fail()
  const g = v as Record<string, unknown>, strength = g.strength ?? base.strength, reach = g.reach ?? base.reach, color = g.color === undefined ? base.color : normalizeColor(g.color), edge = g.edge === undefined ? (g.color === undefined ? base.edge : color) : normalizeColor(g.edge)
  if (Object.keys(g).some((k) => !["color", "edge", "strength", "reach"].includes(k)) || !color || !edge || typeof reach !== "number" || !(reach >= 0 && reach <= 1000) || typeof strength !== "number" || !(strength >= 0 && strength <= 1e4)) return fail()
  return strength ? { color, edge, strength, reach } : null
}

const EXAMPLE = { flow: { speed: 0.5, wind: [0.2, 0], start: 1, end: 6 } }
function flowOf(v: unknown, old: VolumeDef["flow"], usual: number): VolumeDef["flow"] {
  if (v === undefined) return old
  if (v === null || v === false) return undefined
  const base = old ?? { speed: usual, wind: [0, 0] as const, start: null, end: null }, num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x)
  if (v === true) return base
  const q = (num(v) ? { speed: v } : v) as Record<string, unknown>
  if (typeof q !== "object" || Array.isArray(q)) throw new KultureError("bad_params", "`flow` es true, false, una velocidad o { speed, wind, start, end }.", { path: "flow", received: v, example: EXAMPLE })
  for (const k of Object.keys(q)) if (!["speed", "wind", "start", "end"].includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "flow.${k}".`, { path: `flow.${k}`, hint: "Lleva speed, wind, start y end." })
  const { speed = base.speed, wind = base.wind, start = base.start, end = base.end } = q
  if (!num(speed) || speed < 0 || speed > 100) throw new KultureError("bad_params", "`flow.speed` son metros por segundo hacia arriba, de 0 a 100.", { path: "flow.speed", received: speed })
  if (!Array.isArray(wind) || wind.length !== 2 || !wind.every((x) => num(x) && Math.abs(x) <= 100)) throw new KultureError("bad_params", "`flow.wind` es [x, y] en metros por segundo.", { path: "flow.wind", received: wind })
  for (const [k, x] of [["start", start], ["end", end]] as const) if (x !== null && !(num(x) && x >= 0)) throw new KultureError("bad_params", `\`flow.${k}\` es un segundo de la escena, o null.`, { path: `flow.${k}`, received: x })
  if (start !== null && end !== null && (end as number) <= (start as number)) throw new KultureError("bad_params", "`flow.end` va después de `flow.start`.", { path: "flow.end", received: end })
  if ((start !== null || end !== null) && !speed) throw new KultureError("bad_params", "Sin `speed` el humo no sube: no puede empezar ni acabar.", { path: "flow.speed", received: speed })
  return { speed, wind: [wind[0], wind[1]], start: start as number | null, end: end as number | null }
}
/** Lo que miden los remolinos si no se dice: algo menos de la mitad del lado menor. */
const grainFor = (size: Vec3, curl = 0.42): number => sig(Math.min(...size) * curl)

function build(p: Record<string, any>, base: Omit<VolumeDef, "grain"> & { grain?: number; curl?: number }, usual: number): VolumeDef {
  if (p.size && p.height !== undefined) throw new KultureError("bad_params", "Elige `size` (toda la caja) o `height` (solo el alto).")
  if (p.size && !p.size.every((n: number) => n >= 1e-3 && n <= 1e5)) throw new KultureError("bad_params", "`size` son tres medidas en metros mayores que cero: [ancho, fondo, alto].", { path: "size", received: p.size })
  const { curl, flow: was, ...keep } = base
  const size = (p.size ?? (p.height !== undefined ? base.size.map((s) => (s * p.height) / base.size[2]) : base.size)) as Vec3
  return {
    ...keep, size,
    opacity: p.opacity ?? base.opacity, color: p.color ?? base.color, forward: p.forward ?? base.forward,
    billow: p.billow ?? base.billow, soft: p.soft ?? base.soft, seed: p.seed ?? base.seed, cells: p.detail ?? base.cells,
    // Si cambia de tamaño, los remolinos crecen con él
    grain: p.grain ?? (base.grain === undefined ? grainFor(size, curl) : size === base.size ? base.grain : sig((base.grain * Math.min(...size)) / Math.min(...base.size))),
    glow: glowOf(p.glow, base.glow), ...((flow) => (flow ? { flow } : {}))(flowOf(p.flow, was, usual * Math.sqrt(size[2]))),
  }
}

function answer(tx: Tx, o: Obj, extra: Record<string, unknown> = {}) {
  const v = o.volume!, b = bakeVolume(v), box = worldBox(tx.state, o)
  if (!(b.sigma > 0) && v.opacity > 0) tx.warnings.push(`"${o.id}" ha salido vacío: con billow ${v.billow} no queda nada de una forma tan pequeña. Baja \`billow\` o sube \`grain\`.`)
  return { id: o.id, shape: v.shape, size: rv(v.size), min: rv(box.min), max: rv(box.max), opacity: v.opacity, grain: r3(v.grain), cells: b.cells, ...(v.glow ? { glow: v.glow } : {}), ...(v.flow ? { flow: { ...v.flow, speed: r3(v.flow.speed) } } : {}), ...extra }
}

/** Dónde se posa: un punto o encima de un objeto. */
export function spot(tx: Tx, at: unknown): Vec3 {
  if (at === undefined) return [0, 0, 0]
  if (Array.isArray(at) && at.length === 3 && at.every((n) => typeof n === "number" && Number.isFinite(n))) return [...at] as Vec3
  if (typeof at === "string") {
    const b = worldBox(tx.state, tx.obj(at))
    if (boxValid(b)) return [boxCenter(b)[0], boxCenter(b)[1], b.max[2]]
  }
  throw new KultureError("bad_params", "`at` es un punto [x, y, z] o el id de un objeto con tamaño: se pone encima, en su centro.", { path: "at", received: at, example: { op: "volume.create", look: "steam", at: "taza" } })
}

defineOp({
  name: "volume.create",
  label: "Crear humo o fuego",
  summary: `Crea algo que flota en el aire: ${Object.entries(LOOKS).map(([k, v]) => `${k} (${v.does})`).join(", ")}. Sale en render con su sombra y su luz; look enseña dónde está. \`at\` es el centro de su base, o un objeto sobre el que se pone. Con \`from\` toma la forma de una malla cerrada. Para niebla en toda la escena, scene.fog.`,
  params: {
    name: S.str("Nombre; su id sale de aquí.", { optional: true }),
    look: S.enum(Object.keys(LOOKS), "Qué es.", { default: "smoke" }),
    at: S.any("Centro de su base [x, y, z], o el id de un objeto: se pone encima.", { optional: true, names: "object" }),
    shape: S.enum([...SHAPES], "Otra forma: plume (columna que sube), flame, cloud, ball, box, cylinder o bank (un manto en el suelo).", { optional: true }),
    from: S.ref("Malla cerrada de la que toma la forma, el sitio y el tamaño. La malla se esconde.", { optional: true }),
    ...props,
  },
  examples: [{ look: "steam", at: "taza" }, { name: "hoguera", look: "fire", at: [0, 0, 0], height: 0.8 }, { look: "cloud", at: [0, 40, 20], size: [30, 18, 10], seed: 4 }, { name: "nube", look: "cloud", from: "conejo", billow: 0.5 }],
  run(tx, p) {
    // Una llama de dos metros sube más deprisa que una de medio, pero no cuatro veces más: con la raíz de lo que mide
    const { does: _d, speed, wind, cells, ...look } = LOOKS[p.look], base = { ...look, seed: 1, cells: cells ?? 96 }, usual = speed / Math.sqrt(look.size[2])
    p.flow ??= wind ? { speed: speed, wind: [...wind] } : true
    if (p.from === undefined) {
      const at = spot(tx, p.at), def = build(p, { ...base, shape: (p.shape as VolumeShape) ?? look.shape }, usual)
      const o = tx.add({ name: p.name ?? p.look, volume: def, t: at })
      tx.focus([at[0], at[1], at[2] + def.size[2] / 2])
      return answer(tx, o)
    }
    for (const k of ["at", "shape", "size", "height"]) if (p[k] !== undefined) throw new KultureError("bad_params", `Con \`from\`, la forma, el sitio y el tamaño son los de la malla: sobra \`${k}\`.`, { path: k, hint: "Después puedes moverlo y escalarlo con object.transform." })
    const root = tx.obj(p.from), meshes = [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && o.mesh && (o === root || isShown(tx.state, o)))
    const P: number[] = []
    for (const o of meshes) {
      const w = worldMatrix(tx.state, o), T = shownTriangles(o).positions, flip = m4.det3(w) < 0
      for (let i = 0; i < T.length; i += 9) for (const k of flip ? [0, 6, 3] : [0, 3, 6]) P.push(...m4.point(w, [T[i + k], T[i + k + 1], T[i + k + 2]]))
    }
    const b = bodyFrom(P)
    if (!b) throw new KultureError("bad_params", `"${root.id}" no encierra nada: hace falta una malla cerrada con volumen.`, { path: "from", hint: "Mira `ask { what: \"health\" }`: si tiene bordes abiertos, ciérrala con mesh.fill o usa mesh.remesh." })
    const def = build(p, { ...base, shape: "body", size: b.size, body: b.body }, usual), at: Vec3 = [b.min[0] + b.size[0] / 2, b.min[1] + b.size[1] / 2, b.min[2]]
    const o = tx.add({ name: p.name ?? `${root.name} ${p.look}`, volume: def, t: at })
    tx.update(root.id, { visible: false })
    tx.focus([at[0], at[1], at[2] + def.size[2] / 2])
    return answer(tx, o, { hidden: root.id })
  },
})

defineOp({
  name: "volume.update",
  label: "Cambiar humo o fuego",
  summary: "Cambia un volumen: cuánto tapa, color, tamaño, remolinos, borde, luz propia o figura (seed). Para moverlo, girarlo o copiarlo valen las operaciones de siempre (object.*).",
  params: { id: S.ref("Volumen."), shape: S.enum([...SHAPES], "Otra forma.", { optional: true }), ...props },
  examples: [{ id: "humo", opacity: 0.5, seed: 7 }, { id: "hoguera", glow: 20 }],
  run(tx, p) {
    const o = volumeObj(tx, p.id)
    if (o.volume.film) {
      // Lo simulado ya está hecho: se le cambia cómo se ve
      const alien = Object.keys(p).find((k) => k !== "id" && !(k in colorProps) && p[k] !== undefined)
      if (alien) throw new KultureError("bad_params", `"${o.id}" es una simulación: \`${alien}\` no se puede cambiar sin repetirla.`, { path: alien, hint: `Vuelve a pedirla con volume.simulate { name: "${o.name}", … }: sustituye a la de antes. Aquí se cambian ${Object.keys(colorProps).join(", ")}.` })
      const v = o.volume
      tx.update(o.id, { volume: { ...v, opacity: p.opacity ?? v.opacity, color: p.color ?? v.color, forward: p.forward ?? v.forward, glow: glowOf(p.glow, v.glow) } })
      return { id: o.id, opacity: p.opacity ?? v.opacity, color: p.color ?? v.color, glow: glowOf(p.glow, v.glow) }
    }
    const { body, ...rest } = o.volume, shape = (p.shape as VolumeShape) ?? o.volume.shape
    const def = build(p, shape === "body" ? { ...rest, shape, body } : { ...rest, shape }, o.volume.glow ? 1.6 : 0.4)
    tx.update(o.id, { volume: def })
    return answer(tx, tx.obj(o.id))
  },
})

defineOp({
  name: "scene.aerial",
  label: "Aire hasta lo lejos",
  summary: "El aire que hay de aquí a lo lejos en un exterior grande (perspectiva aérea): montañas, ciudades y mares se aclaran, se azulean y pierden contraste con la distancia, y la bruma se acumula abajo. Toma su color del cielo que haya. Es una fórmula: no tarda ni añade ruido, y no hace haces de luz (para eso, scene.fog). { off: true } lo quita.",
  params: {
    visibility: S.num("Hasta dónde se ve donde el aire es más denso, en metros: 150000 aire de alta montaña, 40000 un día claro, 8000 calima.", { optional: true, min: 1, max: 1e7 }),
    height: S.any("En cuántos metros de subida el aire se queda en un tercio: 1500 lo normal, 200 una bruma pegada al fondo del valle. null: igual a cualquier altura.", { optional: true, nullable: true }),
    base: S.num("Altura donde es más denso: el fondo del valle, el mar.", { optional: true }),
    shade: S.any("Hasta qué altura está el aire a la sombra (un valle al amanecer), que lo pone azul oscuro y no del color del horizonte. Una altura, o [en sombra por debajo de, ya al sol a partir de]: poco a poco. null: todo al sol.", { optional: true, nullable: true }),
    banks: S.any("Jirones de niebla sueltos, de bordes difusos: [{ at: [x, y, z], size: [ancho, fondo, alto], opacity }]. Varios juntos y alargados hacen un banco que cruza un valle. null los quita.", { optional: true, nullable: true }),
    color: S.color("Tinte: blanco deja el color del cielo.", { optional: true }),
    blue: S.num("Cuánto más desvía el azul que el rojo: 0 bruma gris, 1 aire de campo, 4 aire puro.", { optional: true, min: 0, max: 5 }),
    off: S.bool("Quitarlo.", { optional: true }),
  },
  examples: [{ visibility: 40000 }, { visibility: 25000, base: -800, height: 400, shade: [-400, -100] }, { banks: [{ at: [0, 3000, -100], size: [900, 300, 80], opacity: 0.5 }] }, { off: true }],
  run(tx, p) {
    const given = Object.keys(p).filter((k) => k !== "off" && p[k] !== undefined)
    if (p.off) {
      if (given.length) throw new KultureError("bad_params", "`off` quita el aire: no lleva nada más.", { path: "off" })
      tx.setScene({ aerial: null })
      return { aerial: null }
    }
    const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v), three = (v: unknown, min: number): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => num(x) && x >= min)
    if (p.height !== undefined && p.height !== null && !(num(p.height) && p.height >= 1)) throw new KultureError("bad_params", "`height` es un número de metros o null.", { path: "height", received: p.height })
    if (num(p.shade)) p.shade = [p.shade, p.shade + 300]
    else if (p.shade !== undefined && p.shade !== null && !(Array.isArray(p.shade) && p.shade.length === 2 && p.shade.every(num) && p.shade[0] < p.shade[1])) throw new KultureError("bad_params", "`shade` es una altura, [de, a] de menor a mayor, o null.", { path: "shade", received: p.shade, example: { op: "scene.aerial", shade: [-300, 0] } })
    if (p.banks !== undefined && p.banks !== null) {
      if (!Array.isArray(p.banks) || p.banks.length > 32) throw new KultureError("bad_params", "`banks` es una lista de hasta 32 jirones.", { path: "banks" })
      p.banks.forEach((b: any, i: number) => { if (!b || !three(b.at, -Infinity) || !three(b.size, 0.01) || !num(b.opacity) || b.opacity < 0 || b.opacity > 1) throw new KultureError("bad_params", `banks[${i}] lleva at [x, y, z], size [ancho, fondo, alto] y opacity de 0 a 1.`, { path: `banks[${i}]`, received: b, example: { op: "scene.aerial", banks: [{ at: [0, 3000, -100], size: [900, 300, 80], opacity: 0.5 }] } }) })
    }
    const aerial = { ...DEFAULT_AERIAL, ...tx.scene.aerial, ...Object.fromEntries(given.map((k) => [k, p[k]])) } as AerialDef
    tx.setScene({ aerial })
    return { aerial }
  },
})

defineOp({
  name: "scene.drift",
  label: "Nieve arrastrada por el viento",
  summary: "El viento frío que se ve: nieve en polvo (o arena, o polvo) que corre a ras de suelo en hebras muy tenues, a rachas, y que al llegar a un canto sigue por el aire. Se mueve sola en un vídeo y en cualquier instante (`time`). `on` dice por qué objetos corre. No se traza: ni ruido ni tiempo. Lo suyo es que casi no se note. { off: true } la quita.",
  params: {
    wind: S.any("Hacia dónde sopla y a cuántos metros por segundo: [x, y]. 6 a 12, un viento que arrastra nieve.", { optional: true }),
    amount: S.any("Cuánto tapa lo más espeso visto desde arriba: 0.05 casi nada, 0.2 se ve, 0.6 ventisca. O una lista de [segundo, cuánto], para que arrecie y amaine.", { optional: true }),
    height: S.num("Alto de la capa: en cuántos metros por encima del suelo cae a un tercio.", { optional: true, min: 0.005, max: 50 }),
    size: S.num("Largo de una hebra, en metros. De ancho mide como una quinta parte.", { optional: true, min: 0.02, max: 100 }),
    gust: S.num("0 pasa por todas partes sin parar; 1, rachas sueltas.", { optional: true, min: 0, max: 1 }),
    on: S.any("El objeto por el que corre, o una lista. null: un suelo llano, a la altura del de la escena.", { optional: true, nullable: true, names: "object" }),
    color: S.color("Blanco nieve, ocre arena.", { optional: true }),
    reach: S.num("Hasta qué distancia de la cámara se mira, en metros.", { optional: true, min: 1, max: 1000 }),
    seed: S.int("Otras rachas con la misma receta.", { optional: true, min: 0, max: 1_000_000 }),
    off: S.bool("Quitarla.", { optional: true }),
  },
  examples: [{ on: "ladera", wind: [-8, 1] }, { on: ["cresta", "rocas"], wind: [6, 0], amount: [[0, 0.05], [4, 0.3], [6, 0.05]], size: 1.2, gust: 0.8 }, { wind: [10, 0], color: "#d9b98a", height: 0.3 }, { off: true }],
  run(tx, p) {
    const given = Object.keys(p).filter((k) => k !== "off" && p[k] !== undefined)
    if (p.off) {
      if (given.length) throw new KultureError("bad_params", "`off` quita la nieve arrastrada: no lleva nada más.", { path: "off" })
      tx.setScene({ drift: null })
      return { drift: null }
    }
    const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v), two = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(num), part = (v: unknown): boolean => num(v) && v >= 0 && v <= 1
    if (p.wind !== undefined && !two(p.wind)) throw new KultureError("bad_params", "`wind` es [x, y], en metros por segundo.", { path: "wind", received: p.wind, example: { op: "scene.drift", wind: [-8, 1] } })
    if (p.amount !== undefined && !part(p.amount) && !(Array.isArray(p.amount) && p.amount.length && p.amount.every((x: unknown, i: number) => two(x) && part(x[1]) && (!i || x[0] > p.amount[i - 1][0])))) throw new KultureError("bad_params", "`amount` es un número de 0 a 1 o una lista de [segundo, cuánto], con los segundos de menos a más.", { path: "amount", received: p.amount, example: { op: "scene.drift", amount: [[0, 0.05], [4, 0.3]] } })
    if (p.on !== undefined && p.on !== null) p.on = (Array.isArray(p.on) ? p.on : [p.on]).map((id: string, i: number) => {
      const o = tx.obj(id)
      if (o.kind !== "mesh") throw new KultureError("wrong_kind", `"${o.id}" no es una malla: la nieve corre por una superficie.`, { path: Array.isArray(p.on) ? `on[${i}]` : "on" })
      return o.id
    })
    const drift = { ...DEFAULT_DRIFT, ...tx.scene.drift, ...Object.fromEntries(given.map((k) => [k, p[k]])) } as DriftDef
    tx.setScene({ drift })
    return { drift }
  },
})

defineOp({
  name: "scene.fog",
  label: "Niebla",
  summary: "Niebla o bruma en toda la escena, y con ella los haces de luz: lo que está lejos se pierde y los focos, las ventanas y el sol se ven en el aire. Se pide por hasta dónde se ve (`visibility`, en metros): para haces en una habitación, unas 5 veces su tamaño; para niebla cerrada, menos que lo que mide la escena. Es una capa desde el suelo hasta `height`, que por encima se desvanece. { off: true } la quita.",
  params: {
    visibility: S.num("Hasta dónde se ve, en metros: a esa distancia ya no se distingue nada.", { optional: true, min: 0.01, max: 1e6 }),
    color: S.color("Color de lo que flota: blanco niebla, ocre polvo.", { optional: true }),
    height: S.any("Alto de la capa en metros, o null: hasta lo más alto de la escena. Bajo, niebla a ras de suelo.", { optional: true, nullable: true }),
    fade: S.any("En cuántos metros se desvanece por encima, o null: un cuarto del alto.", { optional: true, nullable: true }),
    base: S.any("Altura a la que empieza, o null: el suelo.", { optional: true, nullable: true }),
    forward: S.num("Cuánto sigue la luz de frente: 0 igual a todos lados, 0.8 brilla mucho mirando hacia la luz.", { optional: true, min: -0.8, max: 0.9 }),
    off: S.bool("Quitarla.", { optional: true }),
  },
  examples: [{ visibility: 25 }, { visibility: 12, height: 0.4, fade: 0.3 }, { off: true }],
  run(tx, p) {
    if (p.off) {
      if (Object.keys(p).some((k) => k !== "off" && p[k] !== undefined)) throw new KultureError("bad_params", "`off` quita la niebla: no lleva nada más.", { path: "off" })
      tx.setScene({ fog: null })
      return { fog: null }
    }
    const old = tx.scene.fog, fog: { -readonly [K in keyof FogDef]: FogDef[K] } = { ...DEFAULT_FOG, ...old }
    for (const [k, min] of [["height", 1e-3], ["fade", 0], ["base", -Infinity]] as const) {
      const v = p[k]
      if (v === undefined) continue
      if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < min)) throw new KultureError("bad_params", `\`${k}\` es un número de metros o null.`, { path: k, received: v })
      fog[k] = v
    }
    let seen = Infinity
    if (p.visibility !== undefined) fog.visibility = p.visibility
    else if (!old) {
      // Sin decir nada, haces de luz: se ve a unas cinco veces lo que mide la escena
      let size = 0
      for (const o of tx.objects.values()) if (o.kind === "mesh" && isShown(tx.state, o)) size = Math.max(size, ...boxSize(worldBox(tx.state, o)))
      fog.visibility = size ? sig(size * 5) : DEFAULT_FOG.visibility
      seen = size
    }
    if (p.color !== undefined) fog.color = p.color
    if (p.forward !== undefined) fog.forward = p.forward
    tx.setScene({ fog })
    return { fog, ...(seen < Infinity ? { note: `Se ve hasta ${fog.visibility} m: cinco veces lo que mide la escena.` } : {}) }
  },
})
