// Modificadores: cambios no destructivos que se aplican al evaluar la malla. La malla base sigue siendo la sencilla (la que se edita) y lo que se
// ve es el resultado. Se pueden cambiar, quitar, reordenar o «aplicar» (hornear). Qué hace cada uno: src/core/modifiers.ts.

import { type Vec3, m4, r3, rv, sig, v3 } from "../math/vec.ts"
import { type Kind, defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, descendants, evaluatedMesh, flatOf, neutralMesh, morphsThrough, relativeMatrix, uvOf, worldCurve, worldMatrix } from "../core/doc.ts"
import { type BoolTool, type Guide, type Modifier, type ModifierType, type Onto, PARTLY, evaluate, noted, ringStep } from "../core/modifiers.ts"
import { stepOf } from "../core/paths.ts"
import { dependsOn, describeModifiers, liveTools, liveTrouble, refreshLive, toolMesh, toolsOf } from "../core/live.ts"
import { anchorPoint } from "../core/anchor.ts"
import { KultureError } from "../core/errors.ts"
import { reparent } from "../core/tree.ts"
import { stops, stretchOf } from "../mesh/along.ts"
import { walkCurve } from "../mesh/curve.ts"
import { checkBevel } from "../mesh/bevelplan.ts"
import { maskOn } from "../mesh/displace.ts"
import { trianglesOf } from "../mesh/mesh.ts"
import { cagePoints } from "../mesh/lattice.ts"
import { partsFor, profileShape } from "../mesh/profile.ts"
import { checkVary } from "../mesh/thickplan.ts"
import { carrySheets } from "../mesh/sheets.ts"
import type { EdgeSel } from "../mesh/select.ts"
import { normalizeMask } from "../tex/grammar.ts"
import { bevelParams } from "./hard.ts"
import { solidifyParams } from "./meshedit.ts"
import { IMPRINT_EXAMPLES, imprintOf, imprintParams, imprinted } from "./imprint.ts"
import { slotFor, tellEdge, tellThin, tellTight } from "./util.ts"

// ------------------------------------------------------------------ qué lleva cada uno

const only = S.faces("Solo estas caras, elegidas en la malla tal como llega a este modificador."), painted = S.mat("Material de las caras nuevas.", { optional: true })
/** Lo que comparte todo lo que va por una curva. */
const riding = {
  along: S.ref("Curva que sigue (curve.create). El resultado queda sobre ella, esté donde esté el objeto, y si ella cambia o se mueve, también."),
  axis: S.axis("Qué eje de la pieza va hacia delante. x: la pieza como está, con Y a la izquierda y Z arriba; y: girada, igual de pie; z: tumbada, con su frente hacia arriba.", { default: 0 }),
  anchor: S.any('Qué punto de la pieza va sobre la curva: "bottom", "center", "top-left"… o [x, y, z]. Por defecto, su origen (en las figuras básicas, su centro).', { optional: true }),
  range: S.vec2("Entre qué metros de la curva; en negativo, desde el final: [1, -1] deja un metro libre en cada punta.", { optional: true }),
}

export const KINDS: Record<ModifierType, Kind> = {
  mirror: {
    does: "Simetría viva respecto a un plano local: edita un lado y el otro le sigue.",
    params: { axis: S.axis("Eje.", { default: 0 }), offset: S.num("Posición del plano.", { default: 0 }), clip: S.bool("Recortar lo que cruce el plano.", { default: true }) },
    examples: [{ target: "casco", type: "mirror", axis: "x" }],
  },
  subdivision: {
    does: "Redondeo que se puede quitar, con las aristas que se quieran vivas.",
    params: {
      levels: S.int("Niveles.", { default: 1, min: 1, max: 5 }), simple: S.bool("Dividir sin redondear.", { default: false }),
      crease: S.any('Aristas que siguen vivas: una selección ("sharp", { boundaryOf: "top" }, { between: ["top", "side"] }…) o una lista de { edges, amount }. amount va de 0 a 1: 1 viva del todo, 0.5 un redondeo pequeño.', { optional: true }),
    },
    examples: [{ target: "cabeza", type: "subdivision", levels: 2 }, { target: "cojin", type: "subdivision", levels: 3, crease: [{ edges: { boundaryOf: "top" }, amount: 0.5 }] }],
  },
  solidify: { does: "Grosor para una superficie. Regiones: inner y rim.", params: { thickness: S.num("Grosor en metros.", { default: 0.02, min: 1e-6 }), ...solidifyParams, material: painted } },
  array: {
    does: "Copias en fila (offset), en corro o en caracol (around), o por una curva (along).",
    params: {
      count: S.int("Cuántas, contando la primera. En fila, 3 si no se dice; por una curva, las que salgan de `spacing`.", { optional: true, min: 1, max: 20_000 }),
      offset: S.vec3("En fila: lo que avanza cada una [x, y, z]. En corro: lo que sube o se aparta además de girar (una escalera de caracol). Por una curva: lo que se separa de ella, [adelante, izquierda, arriba].", { optional: true }),
      fit: S.num("En fila: metros de la primera a la última. Con `offset`, tantas como quepan (la separación se ajusta un poco); con `count`, repartidas por igual.", { optional: true, min: 1e-6 }),
      around: S.axis("En corro: el eje del objeto alrededor del que giran.", { optional: true }),
      angle: S.num("En corro: grados que ocupan entre todas; 360, la vuelta entera.", { optional: true }),
      center: S.vec3("En corro: por dónde pasa el eje, en coordenadas del objeto.", { optional: true }),
      along: { ...riding.along, optional: true },
      spacing: S.num("Por una curva: metros entre una y otra, ajustados para que casen los extremos. Con `count`, esa distancia justa desde el principio.", { optional: true, min: 1e-6 }),
      roll: S.num("Por una curva: grados que gira cada una sobre la anterior alrededor de la marcha (90 en una cadena).", { optional: true }),
      grow: S.num("Por una curva: tamaño de cada una respecto a la anterior (0.95 van menguando).", { optional: true, min: 0.01, max: 100 }),
      turn: S.bool("Que giren con el corro o con la curva; false las deja mirando todas al mismo lado.", { optional: true }),
      upright: S.bool("Por una curva: de pie aunque suba o baje; solo giran hacia donde va (postes, farolas, árboles).", { optional: true }),
      axis: { ...riding.axis, default: undefined, optional: true }, anchor: riding.anchor, range: riding.range,
    },
    examples: [
      { target: "peldaño", type: "array", count: 8, offset: [0, 0.3, 0.18] }, { target: "poste", type: "array", along: "linde", spacing: 1.5, anchor: "bottom", upright: true }, { target: "eslabon", type: "array", along: "cadena", spacing: 0.05, roll: 90 },
      { target: "radio", type: "array", count: 12, around: "z", center: [0, 0, 0] }, { target: "escalon", type: "array", count: 16, around: "z", angle: 300, offset: [0, 0, 0.18], center: [-0.6, 0, 0] },
    ],
  },
  curve: {
    does: "Dobla la malla con una curva: lo que mide a lo largo se tiende sobre ella. Se corta sola por donde hace falta, y la veta la sigue.",
    params: { ...riding, offset: S.vec3("Lo que se separa de ella: [adelante, izquierda, arriba].", { optional: true }), fit: S.bool("Estirarla hasta ocupar toda la curva (o el tramo de `range`).", { default: false }) },
    examples: [{ target: "tablon", type: "curve", along: "rampa" }, { target: "oruga", type: "curve", along: "rueda", fit: true }],
  },
  bevel: {
    does: "Cantos biselados que se recalculan si cambia la forma: todos los vivos, o los que se digan. Región: bevel.",
    params: {
      width: S.num("Lo que retrocede cada cara desde la arista, en metros. Sin nada, 0.01.", { optional: true, min: 1e-6 }), ...bevelParams, segments: S.int("Tramos (1 = chaflán recto; 3 o más = redondeado). Si no se dice, 2, y con `profile`, 6.", { optional: true, min: 1, max: 32 }),
      angle: S.num("Solo las aristas con más grados que esto entre sus caras.", { default: 30, min: 1, max: 179 }), edges: S.edges("En vez de por su ángulo, estas aristas."), corners: S.any("En vez de aristas, esquinas, como en mesh.bevel: true, \"boundary\", { where }, { near }, { of }.", { optional: true }), tag: S.str("Región de las caras nuevas.", { optional: true }), material: painted,
    },
    examples: [{ target: "caja", type: "bevel", width: 0.01, segments: 3 }, { target: "marco", type: "bevel", edges: { boundaryOf: "front" }, width: 0.02, segments: 6, profile: "cove" }],
  },
  boolean: {
    does: "Resta, une o interseca otro sólido en vivo: la herramienta queda oculta y colgada del objeto, y al moverla se mueve el corte. Las paredes quedan en regiones `<herramienta>.<región>`.",
    params: {
      tool: S.refs("Objeto u objetos que cortan o se unen."), mode: S.enum(["difference", "union", "intersect"], "Qué hacer con la herramienta.", { default: "difference" }),
      keepTool: S.bool("Dejar la herramienta a la vista y suelta (la espiga que entra en su agujero).", { default: false }), tag: S.str("Prefijo de región de las caras de la herramienta (por defecto, su id).", { optional: true }),
      open: S.enum(["sheet", "solid"], "Si la pieza tiene bordes abiertos: sheet, una lámina que se recorta; solid, un sólido sin tapa, que se corta con paredes.", { optional: true }), material: painted,
    },
    examples: [{ target: "caja", type: "boolean", tool: "ventana", mode: "difference", index: 0 }],
  },
  displace: {
    does: "Relieve de verdad según una máscara, la de las capas de los materiales: rocas, terrenos, corteza, ladrillos.",
    params: {
      mask: S.any('Dibujo de 0 a 1: "noise", { noise: { size: 0.1, octaves: 5 } }, { bricks: {…} }… (help { topic: "masks" }).'), height: S.num("Metros que sale la superficie donde la máscara vale 1 (negativo = se hunde)."),
      mid: S.num("Valor de la máscara que no se mueve: 0.5 = la mitad sube y la otra baja.", { default: 0, min: 0, max: 1 }), detail: S.num("Tamaño de los triángulos, en metros. Por defecto, unos 40 000 en total.", { optional: true, min: 1e-6 }),
      direction: S.vec3("Dirección fija, en ejes del objeto, en vez de hacia fuera (terrenos: [0, 0, 1]).", { optional: true }), faces: only,
    },
    examples: [{ target: "roca", type: "displace", mask: { noise: { size: 0.3, octaves: 6 } }, height: 0.1, mid: 0.5 }],
  },
  deform: {
    does: "Estrechar, retorcer, doblar, hinchar… la pieza entera, como mesh.deform. Al doblar y retorcer se corta sola y la veta la sigue.",
    params: {
      kind: S.enum(["taper", "twist", "bend", "inflate", "noise", "spherify", "formula"], "taper estrecha; twist retuerce; bend dobla en arco; inflate hincha; noise irregular; spherify hacia una esfera; formula lleva cada punto a donde digan tres fórmulas, y el dibujo de la textura va con la pieza."), axis: S.axis("Eje (taper, twist, bend).", { default: 2 }), toward: S.axis("bend: hacia qué eje se dobla.", { default: 0 }),
      angle: S.num("twist y bend: grados.", { default: 45 }), start: S.num("taper: escala al principio del eje.", { default: 1, min: 0 }), end: S.num("taper: escala al final.", { default: 0.5, min: 0 }), amount: S.num("inflate y noise: metros.", { default: 0.02 }),
      scale: S.num("noise: tamaño del grano en metros.", { default: 0.2, min: 1e-4 }), seed: S.int("noise: semilla.", { default: 1 }), factor: S.num("spherify: de 0 (nada) a 1 (esfera).", { default: 1, min: 0, max: 1 }),
      segments: S.int("twist y bend: en cuántas rebanadas se corta. Por defecto, las que hagan falta para que se vea curvo; 1, ninguna.", { optional: true, min: 1, max: 1000 }), faces: only,
      to: S.any("formula: [x, y, z], tres fórmulas como en mesh.deform.", { optional: true }), with: S.any("formula: números, cuentas y tablas con nombre, como en mesh.deform.", { optional: true }),
    },
    examples: [{ target: "columna", type: "deform", kind: "twist", angle: 180 }],
  },
  lattice: {
    does: "Una jaula de pocos puntos con nombre que deforma lo de dentro: mueve «top» o «right-front-top» y la malla los sigue, suave.",
    params: {
      points: S.vec3("Puntos de la jaula en cada eje. Con 2 todo va recto; con 3 o más, en curva.", { default: [2, 2, 2] }),
      move: S.any('Metros que se mueve cada grupo de puntos: { top: [0, 0, 0.1], "right-front": [0.05, 0, 0] }. Los nombres se combinan: left, right, front, back, bottom, top, center (el de en medio) y filas sueltas: x1, y0, z2.', { optional: true }),
      scale: S.any("Cuánto se estira cada grupo respecto a su centro: { top: [0.8, 0.8, 1] }.", { optional: true }),
    },
    examples: [{ target: "cojin", type: "lattice", points: [3, 3, 2], move: { "top-center": [0, 0, 0.06] } }],
  },
  wrap: {
    does: "Pega la malla a la superficie de otra: ropa, correas, parches, rótulos sobre algo curvo. Si tiene grosor, lo conserva.",
    params: {
      onto: S.ref("La malla a la que se pega."), gap: S.num("Metros entre las dos.", { default: 0.002 }), amount: S.num("De 0 (nada) a 1 (pegada del todo).", { default: 1, min: 0, max: 1 }),
      direction: S.vec3("Hacia dónde se empuja, en ejes del objeto; sin él, cada punto va al más cercano.", { optional: true }), detail: S.num("Tamaño de los triángulos con los que se amolda. Por defecto, unos 28 a lo largo.", { optional: true, min: 1e-6 }), faces: only,
    },
    examples: [{ target: "cinturon", type: "wrap", onto: "torso", gap: 0.004 }],
  },
  wire: {
    does: "Una jaula: una barra por arista, con sus nudos, en un solo sólido. Rejas, cestas, celosías, estructuras. Regiones: wire y wire.joint.",
    params: {
      thickness: S.num("Lo que miden las barras de lado a lado.", { default: 0.02, min: 1e-6 }), sides: S.int("Lados: 4, cuadradas; 8 o más se ven redondas.", { default: 8, min: 3, max: 64 }), edges: S.edges('Solo estas aristas (por defecto, todas). En una malla importada, "sharp" se salta las diagonales.'), faces: only,
      keep: S.bool("Conservar también la superficie (los plomos de una vidriera).", { default: false }), material: painted,
    },
    examples: [{ target: "farol", type: "wire", thickness: 0.01 }],
  },
  smooth: { does: "Quita bultos y picos; encoge un poco.", params: { iterations: S.int("Pasadas.", { default: 2, min: 1, max: 200 }), factor: S.num("Fuerza de cada pasada, de 0 a 1.", { default: 0.5, min: 0, max: 1 }), faces: only } },
  decimate: { does: "Menos caras con casi la misma forma.", params: { faces: S.int("Triángulos que quedan, como mucho.", { optional: true, min: 1 }), ratio: S.num("O qué parte de ellos: 0.25 = la cuarta parte.", { optional: true, min: 0, max: 1 }), error: S.num("Lo más que puede apartarse la superficie, en metros. Vale solo o como freno.", { optional: true, min: 0 }) } },
  remesh: { does: "Rehace la malla con cuadros parecidos: funde lo que se cruza y tapa huecos.", params: { size: S.num("Lado de los cuadros. Por defecto, 1/80 de su lado mayor.", { optional: true, min: 1e-6 }), sharp: S.num("Se conservan las aristas de más grados que esto.", { default: 35, min: 1, max: 180 }) } },
  weld: { does: "Funde los vértices que están muy cerca.", params: { distance: S.num("Metros.", { default: 0.0001, min: 0 }) } },
  extrude: {
    does: "Saca (o hunde) unas caras, unas aristas o unos puntos, en vivo: lo mismo que mesh.extrude, y se puede cambiar después. Región de las paredes: <tag>.side.",
    params: {
      faces: only, edges: S.edges("O aristas: en un borde abierto, sigue la superficie; en medio, sale una aleta."), points: S.points("O puntos: cada uno sale en pico; `width` es a cuánto de él empieza."), distance: S.num("Metros (negativo hunde)."), direction: S.vec3("Dirección fija en vez de la normal.", { optional: true }), mode: S.enum(["region", "individual"], "Juntas o cada una por su cuenta (por defecto, juntas).", { optional: true }),
      scale: S.num("Escala de lo que sale respecto a su centro (1 si no se dice; de puntos, 0: en punta).", { optional: true, min: 0 }), rotate: S.vec3("Grados que ha girado al llegar al final, repartidos entre los tramos.", { optional: true }), steps: S.int("En cuántos tramos. Con `rotate`, uno cada 15° si no se dice.", { optional: true, min: 1, max: 500 }), width: S.num("Con `points`: a cuánto del punto empieza el pico.", { optional: true, min: 1e-6 }), clean: S.bool("Sin paredes de sobra: a ras de la cara de al lado, esa se alarga o se abre.", { optional: true }), tag: S.str("Nombre para las paredes.", { default: "extrude" }), material: painted,
    },
    examples: [{ target: "torre", type: "extrude", faces: "top", distance: 0.4, scale: 0.7 }, { target: "maza", type: "extrude", points: "sharp", distance: 0.06, width: 0.03 }],
  },
  inset: {
    does: "Un marco dentro de unas caras, en vivo; `depth` hunde lo de dentro (paneles, ventanas). Región del marco: <tag>.rim.",
    params: { faces: { ...only, optional: false }, amount: S.num("Ancho del marco.", { min: 0 }), depth: S.num("Cuánto se hunde (negativo) o sale lo de dentro.", { default: 0 }), mode: S.enum(["individual", "region"], "Un marco por cara o uno alrededor de todas.", { default: "individual" }), tag: S.str("Nombre para el marco.", { default: "inset" }), material: painted },
  },
  imprint: {
    does: "Un dibujo o un texto grabado, en relieve o marcado al ras, que se puede cambiar después: rótulos, logotipos, juntas, surcos. Va con el objeto. Regiones: <tag> y <tag>.side.",
    params: imprintParams, examples: IMPRINT_EXAMPLES.map((e) => ({ target: e.target, type: "imprint", ...e })),
  },
  slice: {
    does: "Corta por planos perpendiculares a un eje; con `clear` borra un lado.",
    params: { axis: S.axis("Eje.", { default: 2 }), at: S.any("Dónde, a lo largo del eje: un número o una lista."), clear: S.enum(["above", "below"], "Borra lo que queda por encima o por debajo.", { optional: true }), cap: S.bool("Tapa el hueco al borrar un lado.", { default: true }), faces: only },
  },
  wave: {
    does: "Una onda que recorre la superficie: agua, una bandera, una alfombra. Con `speed` se mueve sola. Necesita puntos por donde doblarse (subdivision, o segmentos).",
    params: {
      height: S.num("Metros de la cresta al reposo.", { default: 0.05 }), length: S.num("Metros de cresta a cresta.", { default: 0.5, min: 1e-4 }), axis: S.axis("Hacia dónde avanza.", { default: 0 }),
      center: S.vec3("En vez de avanzar por un eje, en círculos desde este punto del objeto (una gota).", { optional: true }), push: S.vec3("Hacia dónde sube, en ejes del objeto; sin él, hacia fuera.", { optional: true }),
      fade: S.num("Se apaga en tantos metros desde donde sale.", { optional: true, min: 1e-6 }), peak: S.num("0, redonda; 1, cresta afilada y valle ancho.", { optional: true, min: 0, max: 1 }), phase: S.num("Cuántas ondas han pasado ya.", { default: 0 }),
      speed: S.num("Metros por segundo a los que avanza: le pone una cuenta a `phase`. 0 la para.", { optional: true }),
    },
    examples: [{ target: "estanque", type: "wave", height: 0.03, length: 0.4, center: [0, 0, 0], push: [0, 0, 1], fade: 2, speed: 0.6 }, { target: "bandera", type: "wave", height: 0.08, length: 0.7, speed: 1.2, where: { gradient: { axis: "x" } } }],
  },
  sea: {
    does: "Mar abierto: miles de olas a la vez, con la fuerza que les da el viento, crestas afiladas y las máscaras `espuma` y `cresta` para su material ({ mask: { mark: 'espuma' } }). En una malla tumbada y dividida. fluid.sea lo pone todo hecho.",
    params: {
      wind: S.num("Viento, en m/s: 3, rizada; 7, marejadilla; 12, marejada con borreguillos; 20, temporal.", { default: 8, min: 0.5, max: 45 }), toward: S.num("Hacia dónde sopla, en grados: 0, hacia +X; 90, hacia +Y.", { default: 0 }),
      height: S.num("Altura de las olas grandes, en metros; sin ella, la que levanta ese viento.", { optional: true, min: 0, max: 40 }), length: S.num("De cresta a cresta en las grandes, en metros; sin ella, la que toca.", { optional: true, min: 0.05, max: 2000 }),
      depth: S.num("Fondo, en metros: con poco, las olas van despacio y se empinan.", { default: 200, min: 0.05 }), chop: S.num("Crestas: 0, redondas; 1, como en el mar; más, muy picudas.", { default: 1, min: 0, max: 2 }), foam: S.num("Espuma: 0, nada; 1, la que toca con ese viento; 3, mucha.", { default: 1, min: 0, max: 6 }),
      loop: S.num("Cada cuántos segundos se repite, sin que se note.", { default: 24, min: 1, max: 600 }), time: S.num("Por qué segundo va.", { default: 0 }), seed: S.int("Otro mar parecido.", { default: 1 }), speed: S.num("Se mueve solo, a este ritmo: 1, el de verdad; 0.5, a cámara lenta; 0, quieto.", { default: 1, min: 0, max: 20 }),
    },
    examples: [{ target: "agua", type: "sea", wind: 10, toward: 30 }],
  },
  build: {
    does: "La malla aparece trozo a trozo: `shown` va de 0 (nada) a 1 (entera), y se anima. Al revés, se deshace.",
    params: {
      shown: S.num("Qué parte se ve ya.", { default: 1, min: 0, max: 1 }), order: S.enum(["x", "y", "z", "-x", "-y", "-z", "random", "index", "mask"], "Por dónde empieza: el lado de menos de un eje (z: desde abajo), al azar, en el orden de sus caras, o por donde menos valga `mask`.", { default: "z" }),
      by: S.enum(["pieces", "faces"], "De pieza suelta en pieza suelta (los ladrillos de un muro) o de cara en cara.", { default: "faces" }), seed: S.int("Con random: otro azar.", { default: 1 }), mask: S.any("Con order: \"mask\", el dibujo que dice el orden: { noise: { size: 0.1 } } se deshace a manchas.", { optional: true }),
    },
    examples: [{ target: "muro", type: "build", shown: 0, order: "z", by: "pieces" }, { target: "hoja", type: "build", shown: 0.4, order: "mask", mask: { noise: { size: 0.05 } } }],
  },
}
// Lo que comparten los que solo mueven puntos
for (const k of PARTLY) Object.assign(KINDS[k as ModifierType].params, {
  strength: S.num("Cuánto manda, de 0 (nada) a 1 (entero). Se anima.", { optional: true, min: 0, max: 1 }),
  where: S.any("Dónde manda y cuánto: una máscara como las de los materiales, de 0 a 1 en cada punto: { gradient: { axis: \"z\" } }, { facing: \"+z\" }, { noise: { size: 0.1 } }, { faces: \"top\" }… (help { topic: \"masks\" }).", { optional: true }),
})
const TYPES = Object.keys(KINDS)

// ------------------------------------------------------------------ de lo que se pide a lo que se guarda

const bad = (path: string, message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path, ...more }) }

/** La curva que se sigue, con su foto. */
function guide(tx: Tx, o: Obj, id: string): Guide {
  const c = tx.obj(id)
  worldCurve(tx.state, c)
  return { id: c.id, curve: c.curve!, matrix: relativeMatrix(tx.state, c, o) }
}
/** La superficie a la que se pega, con la suya. */
function surface(tx: Tx, o: Obj, id: string): Onto {
  const x = tx.meshObj(id)
  if (x.id === o.id) bad("onto", `"${o.id}" no puede pegarse a sí mismo.`)
  if (dependsOn(tx.state, x.id, o.id)) bad("onto", `"${x.id}" ya depende de la forma de "${o.id}": se perseguirían la una a la otra.`)
  return { id: x.id, mesh: toolMesh(x, o), matrix: relativeMatrix(tx.state, x, o) }
}
const vecs = (v: unknown, path: string, even: boolean): Record<string, Vec3> | undefined => {
  if (v === undefined) return undefined
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length) bad(path, `\`${path}\` va por nombres de puntos: { top: [0, 0, 0.1] }.`, { received: v })
  return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, even && typeof x === "number" ? [x, x, x] : Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)) ? (x as Vec3) : bad(`${path}.${k}`, "se esperaban tres números: [x, y, z].", { received: x })]))
}
/** Qué aristas siguen vivas: una selección suelta, una pareja { edges, amount } o una lista de cualquiera de las dos. */
function creases(v: unknown): { edges: EdgeSel; amount: number }[] {
  const one = (x: any, path: string): { edges: EdgeSel; amount: number } => {
    if (x && typeof x === "object" && "edges" in x) {
      const alien = Object.keys(x).find((k) => k !== "edges" && k !== "amount"), amount = x.amount ?? 1
      if (alien) bad(`${path}.${alien}`, `Una arista viva es { edges, amount }: sobra \`${alien}\`.`)
      if (typeof amount !== "number" || !(amount >= 0 && amount <= 1)) bad(`${path}.amount`, "`amount` va de 0 a 1.", { received: amount })
      return { edges: x.edges, amount }
    }
    if (typeof x === "string" || (x && typeof x === "object" && !Array.isArray(x))) return { edges: x, amount: 1 }
    return bad(path, "`crease` es una selección de aristas, o una lista de { edges, amount }.", { received: x, example: { crease: [{ edges: { boundaryOf: "top" }, amount: 1 }] } })
  }
  return Array.isArray(v) ? v.map((x, i) => one(x, `crease[${i}]`)) : [one(v, "crease")]
}
const pickOf = (p: Record<string, any>, ...keys: string[]): Record<string, any> => Object.fromEntries(keys.flatMap((k) => (p[k] === undefined ? [] : [[k, p[k]]])))

/** Las tres maneras de repetir. */
function row(tx: Tx, o: Obj, p: Record<string, any>): Record<string, any> {
  const ways = ["along", "around"].filter((k) => p[k] !== undefined)
  if (ways.length > 1) bad("around", "O en corro (`around`) o por una curva (`along`), no los dos.")
  const way = ways[0] ?? "offset", OWN: Record<string, string[]> = { offset: ["offset", "fit", "count"], around: ["around", "angle", "center", "offset", "turn", "count"], along: ["along", "spacing", "roll", "grow", "turn", "upright", "axis", "anchor", "range", "offset", "count"] }
  const alien = Object.keys(p).find((k) => k in KINDS.array.params && p[k] !== undefined && !OWN[way].includes(k))
  if (alien) bad(alien, `\`${alien}\` no va con ${way === "offset" ? "una fila (offset)" : way === "around" ? "un corro (around)" : "una curva (along)"}: lo suyo es ${OWN[way].join(", ")}.`)
  if (way === "along") {
    if (p.count === undefined && p.spacing === undefined) bad("count", "Di cuántas copias (`count`) o cada cuánto (`spacing`).", { example: { op: "modifier.add", target: o.id, type: "array", along: "riel", spacing: 0.5 } })
    return { along: p.along, axis: p.axis ?? 0, turn: p.turn ?? true, ...pickOf(p, "count", "spacing", "roll", "grow", "upright", "anchor", "range", "offset") }
  }
  if (way === "around") return { around: p.around, count: p.count ?? 6, angle: p.angle ?? 360, center: p.center ?? [0, 0, 0], turn: p.turn ?? true, ...pickOf(p, "offset") }
  if (!p.offset) bad("offset", "En fila, `offset` es lo que avanza cada copia: [x, y, z].", { example: { op: "modifier.add", target: o.id, type: "array", count: 5, offset: [0.5, 0, 0] } })
  if (p.fit === undefined) return { count: p.count ?? 3, offset: p.offset }
  const step = v3.len(p.offset)
  if (step < 1e-9) bad("offset", "Con `fit`, `offset` dice hacia dónde van: no puede ser cero.")
  const count = p.count ?? Math.max(1, Math.round(p.fit / step)) + 1
  return { count, offset: v3.scale(p.offset, p.fit / step / Math.max(1, count - 1)) }
}

/** Un modificador con sus campos comprobados. `old`: el que se está cambiando, del que se conserva lo que no se diga. */
function build(tx: Tx, o: Obj, type: ModifierType, p: Record<string, any>, old?: any): Modifier {
  if (type === "imprint") { const name = p.name ?? old?.name; return { ...(name !== undefined ? { name } : {}), ...imprintOf(tx, o, p, old) } }
  const own: Record<string, any> = Object.fromEntries(Object.keys(KINDS[type].params).filter((k) => p[k] !== undefined && !["tool", "keepTool", "material"].includes(k)).map((k) => [k, p[k]]))
  if (typeof own.anchor === "string") { const { min, max } = evaluatedMesh(o).bbox(); anchorPoint({ min, max }, own.anchor) }
  else if (own.anchor !== undefined && !(Array.isArray(own.anchor) && own.anchor.length === 3 && own.anchor.every((n: unknown) => typeof n === "number"))) bad("anchor", '`anchor` es un punto de la pieza: "bottom", "center"… o [x, y, z].', { received: own.anchor })
  if (type === "array") {
    // Al cambiar una fila por un corro (o por una curva) lo de antes ya no pinta nada
    const mode = (x: Record<string, any>) => (x.along !== undefined ? "along" : x.around !== undefined ? "around" : "offset")
    Object.assign(own, { ...row(tx, o, own) })
    for (const k of Object.keys(own)) if (!(k in row(tx, o, own))) delete own[k]
    if (mode(own) === "along") own.along = typeof own.along === "string" ? guide(tx, o, own.along) : own.along
  } else if (type === "curve") own.along = typeof own.along === "string" ? guide(tx, o, own.along) : own.along
  else if (type === "wrap") own.onto = typeof own.onto === "string" ? surface(tx, o, own.onto) : own.onto
  else if (type === "subdivision" && own.crease !== undefined) own.crease = creases(own.crease)
  else if (type === "displace") own.mask = normalizeMask(own.mask, "mask")
  else if (type === "decimate" && own.faces === undefined && own.ratio === undefined && own.error === undefined) bad("ratio", "Di hasta cuánto se reduce: `faces`, `ratio` o `error`.", { example: { op: "modifier.add", target: o.id, type: "decimate", ratio: 0.3 } })
  else if (type === "deform") {
    if (own.kind === "bend" && own.axis === own.toward) bad("toward", "En bend, `axis` y `toward` deben ser ejes distintos.")
    const used: Record<string, string[]> = { taper: ["axis", "start", "end"], twist: ["axis", "angle", "segments"], bend: ["axis", "toward", "angle", "segments"], inflate: ["amount"], noise: ["amount", "scale", "seed"], spherify: ["factor"], formula: ["to", "with"] }
    if (own.kind === "formula" && own.to === undefined) bad("to", "Falta `to`: a dónde va cada punto.", { example: { op: "modifier.add", target: o.id, type: "deform", kind: "formula", to: ["x", "y", "z + 0.02 * sin(x * 20)"] } })
    for (const k of Object.keys(own)) if (!["kind", "faces", "strength", "where"].includes(k) && !used[own.kind].includes(k)) delete own[k]
  } else if (type === "slice") {
    const at = Array.isArray(own.at) ? own.at : [own.at]
    if (!at.length || !at.every((n: unknown) => typeof n === "number" && Number.isFinite(n))) bad("at", "`at` debe ser un número o una lista de números.", { received: own.at })
    if (own.clear && at.length > 1) bad("at", "Con `clear` solo se admite un corte.")
    own.at = at
  } else if (type === "lattice") {
    if (!own.points.every((n: number) => Number.isInteger(n) && n >= 1 && n <= 32)) bad("points", "`points` son enteros de 1 a 32: [3, 3, 2].", { received: own.points })
    Object.assign(own, { move: vecs(own.move, "move", false), scale: vecs(own.scale, "scale", true) })
    if (!own.move && !own.scale) bad("move", "Di qué puntos se mueven (`move`) o se estiran (`scale`).", { example: { op: "modifier.add", target: o.id, type: "lattice", scale: { top: [0.8, 0.8, 1] } } })
    for (const k of ["move", "scale"]) for (const name of Object.keys(own[k] ?? {})) cagePoints(name, own.points, `${k}.${name}`)
    for (const k of ["move", "scale"]) if (own[k] === undefined) delete own[k]
  }
  if (type === "extrude") {
    // Una selección cada vez: la que se acaba de decir manda sobre la que había
    const ways = ["faces", "edges", "points"].filter((k) => own[k] !== undefined), said = ways.filter((k) => old?.[k] === undefined || JSON.stringify(old[k]) !== JSON.stringify(own[k]))
    if (ways.length > 1 && said.length === 1) {
      for (const k of ways) if (k !== said[0]) delete own[k]
      // Y lo que solo valía para la de antes, también fuera
      for (const k of said[0] === "faces" ? ["width"] : said[0] === "points" ? ["mode", "clean"] : ["width", "mode", "clean"]) if (own[k] === old?.[k]) delete own[k]
    }
    else if (ways.length !== 1) bad(ways[1] ?? "faces", ways.length ? `Una selección cada vez: ${ways.map((k) => `\`${k}\``).join(" o ")}.` : "Di qué se extruye: `faces`, `edges` o `points`.", { example: { op: "modifier.add", target: o.id, type: "extrude", faces: "top", distance: 0.1 } })
  }
  if (type === "solidify") checkVary(own.vary)
  if (type === "bevel") {
    if (own.edges !== undefined && old === undefined) own.angle = 30
    // Uno de los dos manda: el que se acaba de decir
    if (own.radius !== undefined && own.width !== undefined) delete own[old?.radius === undefined ? "width" : "radius"]
    if (own.width === undefined && own.radius === undefined && !own.widths?.length) own.width = 0.01
    if (own.corners === undefined) checkBevel(own)
    own.segments ??= partsFor(own.profile, 2)
    if (own.corner === "miter" && !profileShape(own.profile, own.segments).even) bad("corner", "A inglete, el perfil tiene que ser igual por los dos lados.", { hint: 'Usa corner: "round", o un perfil simétrico: "round", "cove", "steps", "bead".' })
  }
  if (own.where !== undefined) own.where = normalizeMask(own.where, "where")
  if (type === "sea") delete own.speed
  if (type === "wave") { delete own.speed; if (own.push && v3.len(own.push) < 1e-9) bad("push", "`push` es una dirección: [0, 0, 1].", { received: own.push }) }
  if (type === "build") {
    if ((own.order === "mask") !== (own.mask !== undefined)) { if (own.mask !== undefined && p.order === undefined) own.order = "mask"; else if (own.order === "mask") bad("mask", "Con order: \"mask\", falta el dibujo: { noise: { size: 0.1 } }."); else delete own.mask }
    if (own.mask !== undefined) own.mask = normalizeMask(own.mask, "mask")
  }
  // Una región que no está o una marca que no lleva valen 0 en todas partes: el modificador no haría nada, y hay que decirlo
  for (const mask of [own.where, own.mask]) if (mask !== undefined && mask !== old?.where && mask !== old?.mask) {
    const mesh = evaluatedMesh(o)
    if (mesh.nf) for (const w of maskOn({ id: o.id, mesh, tri: trianglesOf(mesh, 30), smooth: 30, toTex: m4.identity() }, mask).warnings) if (!tx.warnings.includes(w) && !/no lleva la marca/.test(w)) tx.warnings.push(w)
    if (/"mark":/.test(JSON.stringify(mask))) tx.warnings.push("Un modificador no lee las marcas de la malla (`mark`): ahí esa máscara vale 0. Usa una región, unas caras, un degradado o un dibujo.")
  }
  const name = p.name ?? old?.name
  return { ...(name !== undefined ? { name } : {}), ...(old?.tools ? { tools: old.tools } : {}), ...(old?.frame ? { frame: old.frame } : {}), ...(p.material !== undefined ? { slot: slotFor(tx, o.id, p.material) } : old?.slot !== undefined ? { slot: old.slot } : {}), type, ...own } as Modifier
}

const stack = (o: Obj): string => `Su pila es: [${o.modifiers.map((m, i) => `${i}: ${m.type}${m.name !== undefined && m.name !== m.type ? ` «${m.name}»` : ""}`).join(", ") || "vacía"}].`
/** Dos no se pueden llamar igual: no se sabría a cuál se pide algo. */
function freeName(o: Obj, name: string | undefined): void {
  if (name !== undefined && o.modifiers.some((m) => m.name === name)) throw new KultureError("duplicate", `"${o.id}" ya tiene un modificador «${name}».`, { path: "name", hint: `Dale otro nombre. ${stack(o)}` })
}

/** Lo que mide la malla que se ve. */
function shape(o: Obj): Record<string, unknown> {
  const m = evaluatedMesh(o), b = m.bbox()
  if (m.nf > 3_000_000) throw new KultureError("too_heavy", `Con este modificador "${o.id}" pasaría a ${m.nf} caras.`, { hint: "Baja niveles o copias." })
  return { id: o.id, modifiers: describeModifiers(o), verts: m.nv, faces: m.nf, min: rv(b.min), max: rv(b.max) }
}
/** Lo que conviene saber de lo que ha hecho uno en concreto. */
function outcome(tx: Tx, o: Obj, i: number): Record<string, unknown> {
  const m = o.modifiers[i], before = evaluate(o.mesh!, o.modifiers.slice(0, i), o.smooth).mesh
  if (m.type === "array" && "along" in m) { const w = walkCurve(m.along.curve, m.along.matrix), { at, step } = stops(w, m); return { copies: at.length, spacing: r3(step), curveLength: r3(w.length) } }
  if (m.type === "imprint") return imprinted(tx, o, i)
  if (m.type === "solidify") { const { thinned = 0, least = 0 } = noted(o.mesh!, o.modifiers, i, o.smooth); tellThin(tx, o.id, { thinned, least }); return {} }
  if (m.type === "inset") { const { tight = 0, of = 0, least = 0 } = noted(o.mesh!, o.modifiers, i, o.smooth); if (tight === of && tight) tx.warnings.push(`El marco de "${o.id}" no cabe: se queda en ${sig(least)} m.`); else tellTight(tx, o.id, "modifier inset", { tight, of, least }); return {} }
  if (m.type === "bevel" && m.corners === undefined) {
    tellEdge(tx, "modifier bevel: ", o.id, evaluate(o.mesh!, o.modifiers.slice(0, i + 1), o.smooth).mesh, m.tag ?? "bevel", `Prueba con menos \`width\`${m.profile === undefined ? "" : " o con el perfil redondo"}.`)
    return {}
  }
  if (m.type === "boolean") {
    const { capped = 0, turned = 0 } = noted(o.mesh!, o.modifiers, i, o.smooth)
    if (capped) tx.warnings.push(`La boolean de "${o.id}" ha tapado para operar ${capped > 1 ? `${capped} piezas que estaban abiertas` : "una pieza que estaba abierta"}. Míralo con ask { what: "health" }.`)
    if (turned) tx.warnings.push(`La boolean de "${o.id}" ha dado la vuelta a una pieza con las caras hacia dentro. Se arregla con mesh.flip.`)
  }
  if (m.type === "array" && "around" in m) return { copies: m.count, step: r3(ringStep(m)) }
  if (m.type === "curve") {
    const w = walkCurve(m.along.curve, m.along.matrix), [a, b] = stretchOf(w, m.range), { min, max } = before.bbox(), long = max[m.axis] - min[m.axis], end = a + (m.offset?.[0] ?? 0) + long
    if (!m.fit && !w.closed && end > b + 1e-6 * w.length) tx.warnings.push(`"${o.id}" mide ${r3(long)} m y la curva acaba antes: los últimos ${r3(end - b)} m siguen rectos. Con fit: true se ajusta a ella.`)
    return { curveLength: r3(w.length), covers: [r3(a), r3(m.fit ? b : end)] }
  }
  if (m.type === "decimate") { const tris = (x: typeof before): number => x.FV.length - 2 * x.nf; return { triangles: { before: tris(before), after: tris(evaluate(o.mesh!, o.modifiers.slice(0, i + 1), o.smooth).mesh) } } }
  return {}
}
/** Lo que se veía redondo sigue viéndose redondo: el relieve y las barras de muchos lados piden un suavizado mayor. */
function rounder(tx: Tx, o: Obj, m: Modifier): Obj {
  const need = m.type === "displace" ? 60 : m.type === "wire" && m.sides >= 6 ? Math.ceil(360 / m.sides) + 5 : 0
  return o.smooth > 0 && o.smooth < need ? tx.update(o.id, { smooth: need }) : o
}

/** El volumen de lo que se ve, en metros cúbicos del mundo; null si no es un sólido. */
const volume = (tx: Tx, o: Obj): number | null => {
  const m = evaluatedMesh(o)
  for (const f of m.edges().values()) if (f.length !== 2) return null
  return sig(m.volume() * Math.abs(m4.det3(worldMatrix(tx.state, o))))
}

/** Prepara las herramientas de una booleana viva: las esconde y las cuelga del objeto, para que se muevan y se copien con él. */
function attach(tx: Tx, o: Obj, ids: string[] | undefined, keep: boolean, tag?: string): BoolTool[] {
  if (!ids?.length) throw new KultureError("bad_params", "Una booleana necesita `tool`: el objeto que corta o se une.", { path: "tool", example: { op: "modifier.add", target: o.id, type: "boolean", tool: "taladro", mode: "difference" } })
  for (const id of ids) {
    const t = tx.meshObj(id)
    if (t.id === o.id) throw new KultureError("bad_params", `"${o.id}" no puede ser su propia herramienta.`, { path: "tool" })
    if (dependsOn(tx.state, t.id, o.id)) throw new KultureError("bad_params", `"${t.id}" ya depende de la forma de "${o.id}": se perseguirían la una a la otra.`, { path: "tool" })
  }
  if (!keep) {
    const used = new Set([...liveTools(tx.objects)].flatMap(([id, tools]) => (id === o.id ? [] : tools)))
    for (const id of ids) {
      // Se queda donde está si ya sirve a otro, o si es el objeto el que cuelga de ella
      if (!used.has(id) && !descendants(tx.state, id).some((d) => d.id === o.id)) reparent(tx, id, o.id)
      tx.update(id, { visible: false })
    }
  }
  const now = tx.obj(o.id)
  if (now.skin?.mats && ids.some((id) => tx.obj(id).skin?.rig !== now.skin!.rig)) tx.warnings.push(`"${o.id}" está posado y el corte se hace sobre su forma en reposo: coloca la herramienta con rig.pose { target: "${now.skin.rig}", reset: true }, y vuelve a posarlo después.`)
  return ids.map((id) => ({ id, prefix: tag ?? id, mesh: toolMesh(tx.obj(id), now), matrix: relativeMatrix(tx.state, tx.obj(id), now), smooth: tx.obj(id).smooth }))
}

/** Comprueba que la pila de un objeto se puede hacer entera. Si una herramienta no llega, se avisa al acabar el lote. */
function working(tx: Tx, id: string): Obj {
  refreshLive(tx)
  const o = tx.obj(id), t = liveTrouble(tx.state, o)
  if (t?.error) throw t.error
  return o
}

/** Las herramientas que ya no usa nadie vuelven a verse. */
function release(tx: Tx, ids: string[]): string[] {
  const used = new Set([...liveTools(tx.objects).values()].flat()), out = [...new Set(ids)].filter((id) => tx.objects.has(id) && !used.has(id) && !tx.obj(id).visible)
  for (const id of out) tx.update(id, { visible: true })
  return out
}

/** Una onda, o un mar, que avanza sola: una cuenta en su fase, a tantos metros por segundo (el mar, en su tiempo). Con 0 se queda donde esté. */
function flowing(tx: Tx, id: string, i: number, speed: number): void {
  let o = tx.obj(id), m = o.modifiers[i] as Extract<Modifier, { type: "wave" | "sea" }>, name = m.name, sea = m.type === "sea"
  if (name === undefined) {
    for (let n = 1; name === undefined || o.modifiers.some((x) => x.name === name); n++) name = n > 1 ? `${m.type}-${n}` : m.type
    o = tx.update(id, { modifiers: o.modifiers.with(i, { ...m, name } as Modifier) })
  }
  const what = `modifiers.${stepOf(name)}.${sea ? "time" : "phase"}`, { [what]: _old, ...rest } = o.motion?.drives ?? {}, drives = speed ? { ...rest, [what]: { text: `value + time * ${Number((m.type === "sea" ? speed : speed / m.length).toPrecision(6))}` } } : rest, { drives: _d, ...motion } = o.motion ?? {}
  tx.update(id, { motion: Object.keys(drives).length ? { ...motion, drives } : Object.keys(motion).length ? motion : undefined })
}

defineOp({
  name: "modifier.add",
  label: "Añadir modificador",
  kinds: { by: "type", of: KINDS },
  summary:
    "Añade a una malla un cambio vivo: la malla base sigue siendo la sencilla, y si ella, la curva o el objeto del que dependa cambian, se rehace solo. Van en pila, cada uno sobre lo que deja el anterior. Después, modifier.update cambia un número, y modifier.apply los hornea.",
  params: {
    target: S.ref("Objeto de malla."),
    type: S.enum(TYPES, "Cuál. Cada uno lleva sus propios parámetros."),
    name: S.str("Su nombre, para pedirlo después: modifier.update { name }, anim.tween { set: { \"canto.width\": 0.02 } }. Sin él vale su tipo.", { optional: true }),
    index: S.int("Posición en la pila: 0 va antes que todos. Una boolean puesta antes que un bevel sale con los cantos biselados.", { optional: true, min: 0 }),
  },
  examples: TYPES.flatMap((t) => KINDS[t as ModifierType].examples?.slice(0, 1) ?? []),
  run(tx, p) {
    let o: Obj = tx.meshObj(p.target)
    if (p.index !== undefined && p.index > o.modifiers.length) throw new KultureError("bad_params", `\`index\` va de 0 a ${o.modifiers.length}: "${o.id}" tiene ${o.modifiers.length} modificadores.`, { path: "index", hint: stack(o) })
    freeName(o, p.name)
    const live = p.type === "boolean", at = p.index ?? o.modifiers.length, before = live ? volume(tx, o) : null, mod: any = build(tx, o, p.type, p)
    if (live) mod.tools = attach(tx, o, p.tool, p.keepTool, p.tag)
    o = tx.obj(o.id)
    const modifiers = [...o.modifiers]
    modifiers.splice(at, 0, mod)
    tx.update(o.id, { modifiers })
    if (p.speed !== undefined) flowing(tx, o.id, at, p.speed)
    o = rounder(tx, working(tx, o.id), mod)
    tx.focus(live ? p.tool[0] : o.id)
    return { ...shape(o), ...outcome(tx, o, at), ...(live ? { volume: { before, after: volume(tx, o) } } : {}) }
  },
})

const pickParams = {
  index: S.int("Posición en la pila (0 es el primero).", { optional: true, min: 0 }),
  type: S.enum(TYPES, "O el tipo.", { optional: true }),
  name: S.str("O su nombre, si se le puso.", { optional: true }),
}

/** Los modificadores que se piden por su posición o por su tipo. Si solo hay uno, no hace falta decir cuál. */
function chosen(o: Obj, p: Record<string, any>): number[] {
  if (p.name !== undefined) {
    const i = o.modifiers.findIndex((m) => m.name === p.name)
    if (i < 0) throw new KultureError("not_found", `"${o.id}" no tiene ningún modificador «${p.name}».`, { path: "name", hint: stack(o) })
    return [i]
  }
  if (p.index === undefined && !p.type) {
    if (o.modifiers.length === 1) return [0]
    throw new KultureError("bad_params", "Indica `index` o `type`.", { hint: stack(o) })
  }
  if (p.index !== undefined && p.index >= o.modifiers.length) throw new KultureError("not_found", `"${o.id}" no tiene modificador en la posición ${p.index}.`, { hint: stack(o) })
  const out = o.modifiers.flatMap((m, i) => ((p.index === undefined || i === p.index) && (!p.type || m.type === p.type) ? i : []))
  if (!out.length) throw new KultureError("not_found", `"${o.id}" no tiene ningún modificador ${p.type}${p.index === undefined ? "" : ` en la posición ${p.index}`}.`, { hint: stack(o) })
  return out
}

defineOp({
  name: "modifier.update",
  label: "Cambiar modificador",
  kinds: { by: "type", of: KINDS, patch: true, known: (tx, raw) => { const o = typeof raw.target === "string" ? tx.objects.get(raw.target) : undefined; return typeof raw.name === "string" ? o?.modifiers.find((m) => m.name === raw.name)?.type : typeof raw.index === "number" ? o?.modifiers[raw.index]?.type : o?.modifiers.length === 1 ? o.modifiers[0].type : undefined } },
  summary: "Cambia un modificador sin quitarlo ni moverlo de su sitio en la pila: el ancho de un bevel, las copias de un array, el modo o la herramienta de una boolean. Solo cambia lo que indiques. Con `to`, lo lleva a otra posición.",
  params: {
    target: S.ref("Objeto de malla."),
    ...pickParams,
    to: S.int("Posición nueva en la pila.", { optional: true, min: 0 }),
  },
  examples: [{ target: "caja", type: "bevel", width: 0.003 }, { target: "valla", type: "array", count: 12 }, { target: "caja", type: "boolean", to: 0 }],
  run(tx, p, written) {
    let o: Obj = tx.meshObj(p.target)
    const at = chosen(o, p), i = at[0], old = o.modifiers[i]
    if (at.length > 1) throw new KultureError("bad_params", `"${o.id}" tiene ${at.length} modificadores ${p.type}: di cuál con \`index\`.`, { path: "index", hint: stack(o) })
    if (p.to !== undefined && p.to >= o.modifiers.length) throw new KultureError("bad_params", `\`to\` va de 0 a ${o.modifiers.length - 1}: "${o.id}" tiene ${o.modifiers.length} modificadores.`, { path: "to", hint: stack(o) })
    const own = Object.keys(KINDS[old.type].params), given = own.filter((k) => written.has(k) && k !== "keepTool")
    if (!given.length && p.to === undefined) throw new KultureError("bad_params", "Di qué cambia.", { hint: `Un ${old.type} lleva: ${own.join(", ")}. Con \`to\` cambia de posición.` })
    // Si pasa de fila a corro o a curva, lo de antes no cuenta
    const { slot: _slot, tools: _tools, ...was } = old as Record<string, any>, turns = old.type === "array" && ["along", "around"].some((k) => written.has(k) && !(k in old)) ? pickOf(was, "count") : was
    const mod: any = build(tx, o, old.type, { ...turns, ...Object.fromEntries(given.map((k) => [k, p[k]])) }, old)
    o = tx.obj(o.id)
    if (p.tool) {
      mod.tools = attach(tx, o, p.tool, p.keepTool ?? false, p.tag)
      o = tx.obj(o.id)
    }
    const modifiers = [...o.modifiers]
    modifiers.splice(i, 1)
    modifiers.splice(p.to ?? i, 0, mod)
    tx.update(o.id, { modifiers })
    if (p.speed !== undefined) flowing(tx, o.id, p.to ?? i, p.speed)
    const shown = p.tool ? release(tx, toolsOf([old])) : []
    o = rounder(tx, working(tx, o.id), mod)
    tx.focus(o.id)
    return { ...shape(o), ...outcome(tx, o, p.to ?? i), ...(shown.length ? { shown } : {}) }
  },
})

defineOp({
  name: "modifier.remove",
  label: "Quitar modificador",
  summary: "Quita un modificador por su posición en la pila (0 es el primero) o todos los de un tipo. La herramienta de una boolean vuelve a verse.",
  params: { target: S.ref("Objeto de malla."), ...pickParams },
  examples: [{ target: "cabeza", type: "subdivision" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), out = new Set(chosen(o, p))
    const n = tx.update(o.id, { modifiers: o.modifiers.filter((_, i) => !out.has(i)) })
    const shown = release(tx, toolsOf(o.modifiers))
    tx.focus(o.id)
    return { id: o.id, modifiers: describeModifiers(n), ...(shown.length ? { shown } : {}) }
  },
})

defineOp({
  name: "modifier.apply",
  label: "Aplicar modificadores",
  summary: "Hornea los modificadores en la malla base: lo que se veía pasa a ser la geometría real y la pila queda vacía. Con `index`, solo hasta ese. Las herramientas de sus booleanas se borran, salvo con `keepTool`; las curvas se quedan.",
  params: {
    target: S.ref("Objeto de malla."),
    index: S.int("Hornea desde el primero hasta el de esta posición, incluido, y deja vivos los demás.", { optional: true, min: 0 }),
    keepTool: S.bool("Conservar las herramientas de sus booleanas, a la vista.", { default: false }),
  },
  examples: [{ target: "casco" }],
  run(tx, p) {
    const o = tx.meshObj(p.target)
    if (!o.modifiers.length) throw new KultureError("no_effect", `"${o.id}" no tiene modificadores.`)
    const trouble = liveTrouble(tx.state, o)
    if (trouble?.error) throw trouble.error
    if (p.index !== undefined && p.index >= o.modifiers.length) throw new KultureError("not_found", `"${o.id}" no tiene modificador en la posición ${p.index}.`, { path: "index", hint: stack(o) })
    const done: Obj = { ...o, modifiers: o.modifiers.slice(0, (p.index ?? o.modifiers.length) + 1) }, mesh = neutralMesh(done), morphs = morphsThrough(done), uv = uvOf(done)
    const lost = Object.keys(o.morphs?.keys ?? {}).filter((k) => !morphs?.keys[k])
    if (lost.length) tx.warnings.push(`"${o.id}": con ${lost.map((k) => `«${k}»`).join(", ")} los modificadores dan otras caras, y esa forma no se puede conservar.`)
    // Con su dibujo donde estaba: lo doblado recuerda la forma recta
    tx.update(o.id, { mesh, modifiers: o.modifiers.slice(done.modifiers.length), pattern: flatOf(done), ...(uv ? { uv: { data: uv, mesh } } : {}), ...(o.sheets ? { sheets: carrySheets(o.sheets, mesh) } : {}), ...(o.morphs ? { morphs } : {}) })
    const shown = p.keepTool ? release(tx, toolsOf(done.modifiers)) : []
    tx.focus(o.id)
    return { id: o.id, verts: mesh.nv, faces: mesh.nf, ...(shown.length ? { shown } : {}) }
  },
})
