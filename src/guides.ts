// Lo que cuenta help de una familia además de la lista de sus operaciones: para qué sirve cada cosa y recetas enteras. Las recetas se ejecutan en
// las pruebas (test/curvas.test.ts): si una deja de valer, se sabe.

export const FAMILY: Record<string, Record<string, unknown>> = {
  component: {
    summary: "Un componente es un guion con parámetros que se queda en la escena: component.update { target: 'silla', args: { alto: 1 } } lo rehace en su sitio. Sus copias comparten la receta y cada una tiene sus valores. Es lo que ahorra más trabajo: lo que ya está hecho se pide con `kind`, y lo que vayas a repetir o retocar se hace una vez.",
    ready: "component.create { kind: 'chair', args: { height: 0.95, wood: 'walnut' }, at: [1, 0, 0] } pone uno ya hecho, a tamaño real, con sus cantos matados y sus materiales. Mira hacia −Y y apoya en z = 0. Los que hay, con sus parámetros y lo que valen si no se dicen, en `kinds`.",
    write: [
      "component.create { name, script }: el guion es como el de do { script }, construido alrededor del origen, con el frente hacia −Y y apoyado en z = 0.",
      "Sus parámetros son lo que coge de args: const { alto = 0.9, patas = 4 } = args. Lo que convenga saber de ellos, en comentarios al principio: // alto: 0.4..2 altura del respaldo, // madera: roble | nogal.",
      "check(condición, 'por qué') para lo que no pueda ser. Los nombres de las piezas (pata, tapa) son sus ids: siguen siendo los mismos al rehacerlo.",
      "Solo puede hacer y cambiar lo suyo. Puede mirar lo de fuera por su nombre (ask, bounds) y, si eso cambia, se rehace: una valla por una curva, un mantel del tamaño de la mesa.",
      "Uno puede llevar otros dentro: component.create dentro del guion.",
    ],
    change: [
      "component.update { target: 'silla*', args }: a varios a la vez, con un rango o un comodín. Con script o params cambia la receta de toda la familia; con only: true, solo la de ese.",
      "Lo que se haya movido, pintado, ocultado, quitado o colgado de sus piezas se conserva. La forma editada a mano se perdería: avisa, y con force: true sigue.",
      "component.detach lo deja como un grupo normal. ask { what: 'component', id } da el guion, sus valores, sus copias y lo tocado a mano.",
    ],
    copies: "object.duplicate copia uno con todo; component.create { like: 'silla', args: { alto: 0.7 }, at } hace otro igual con lo que se diga distinto.",
    recipes: [
      { what: "un comedor para seis, con la mesa y las sillas a juego", do: [{ op: "component.create", kind: "table", name: "mesa", args: { width: 1.8, wood: "walnut" } }, { op: "component.create", kind: "chair", name: "silla", args: { wood: "walnut", slats: 4 }, at: [-0.5, -0.62, 0], rotate: [0, 0, 180] }, { op: "object.duplicate", target: "silla", move: [0.5, 0, 0], count: 2 }, { op: "component.create", like: "silla", at: [-0.5, 0.62, 0] }, { op: "component.create", like: "silla", at: [0, 0.62, 0] }, { op: "component.create", like: "silla", at: [0.5, 0.62, 0] }] },
      { what: "una habitación con su cama, y la puerta entreabierta", do: [{ op: "component.create", kind: "room", name: "cuarto", args: { width: 4.2, depth: 3.6, openings: [{ wall: "right", kind: "window", x: 0.2, width: 1.5 }, { wall: "left", kind: "door", x: -0.8, args: { open: 35 } }] } }, { op: "component.create", kind: "bed", name: "cama", at: [0, 0.7, 0] }] },
      { what: "uno propio, y otro más alto", do: [{ op: "component.create", name: "taburete", script: "// Un taburete\n// alto: 0.3..1.2\nconst { alto = 0.6, patas = 4 } = args\nmesh.cylinder('asiento', { radius: 0.17, height: 0.03, segments: 48, at: [0, 0, alto - 0.015] })\nfor (const p of ring(patas, 0.12)) mesh.cylinder('pata', { radius: 0.014, height: alto - 0.02, at: p + [0, 0, alto / 2 - 0.01] })" }, { op: "component.create", like: "taburete", args: { alto: 0.8, patas: 3 }, at: [0.6, 0, 0] }] },
      { what: "una barandilla que sigue a una curva", do: [{ op: "curve.create", name: "borde", points: [[0, 0, 0], [3, 0, 0], [5, 2, 0]], curve: 10 }, { op: "component.create", kind: "railing", name: "barandilla", args: { along: "borde" } }] },
    ],
  },
  curve: {
    summary: "Una curva es una línea con nombre por la que van cosas: raíles, cables, molduras, vallas, cadenas, correas, trenes. Se dibuja una vez y todo lo que va por ella la sigue: al cambiar un punto o moverla, se rehace.",
    make: [
      "curve.create { name, points }: de punto a punto. bend: 0.5 redondea las esquinas con ese radio; curve: 8 la hace suave por los puntos; closed: true la cierra.",
      "curve.create { name, from: 'copa', edges: { boundaryOf: 'top' }, offset: 0.002 }: sacada del borde de una malla. Su «arriba» es hacia donde miraba la superficie, así que lo que vaya por ella se apoya en ella (ribetes, costuras, correas).",
      "tilt la inclina hacia la derecha de quien avanza (peraltes): un número, o uno por punto. up dice hacia dónde queda arriba.",
      "curve.update { target, points: { '2': [1, 0, 3] } } cambia un punto; move: { '2': [0, 0, 0.5] } lo desplaza; reverse: true le da la vuelta.",
    ],
    use: {
      "mesh.tube o mesh.sweep { path: { curve: 'via' } }": "un tubo o un perfil cualquiera por ella: cables, raíles, molduras, marcos",
      "modifier.add { type: 'array', along: 'via', spacing: 0.4 }": "copias cada tantos metros: traviesas, perlas, eslabones (roll: 90); con upright: true, de pie aunque suba (postes, árboles)",
      "modifier.add { type: 'curve', along: 'via', fit: true }": "una pieza entera doblada con ella, con su veta: tablones, cintas, orugas, letreros",
      "anim.path { target, path: { curve: 'via' }, speed: 3 }": "algo que va por ella, con sus cuestas y su peralte: un tren, una cámara",
      "anim.walk { target, path: { curve: 'senda' } }": "un personaje que anda por ella",
    },
    ask: "ask { what: 'curve', object: 'via', at: [0, 2.5] }: lo que mide y, a tantos metros, el punto, hacia dónde va y los giros (`rotate`) que ponen un objeto mirando hacia ahí.",
    notes: ["No sale en el render ni en el glb: es una guía. look y el visor la dibujan.", "Un tubo o un perfil editado después a mano deja de seguirla, y se avisa: lo que deba durar, con modificadores."],
    recipes: [
      { what: "una valla que sube la cuesta", do: [{ op: "curve.create", name: "linde", points: [[0, 0, 0], [4, 0, 0.6], [7, 2, 0.4]], curve: 8 }, { op: "mesh.box", name: "poste", size: [0.1, 0.1, 1.1] }, { op: "modifier.add", target: "poste", type: "array", along: "linde", spacing: 1.2, anchor: "bottom", upright: true }, { op: "mesh.box", name: "larguero", size: [7, 0.03, 0.12] }, { op: "modifier.add", target: "larguero", type: "curve", along: "linde", fit: true, offset: [0, -0.065, 0.8] }] },
      { what: "una vía con su vagón", do: [{ op: "curve.create", name: "via", points: [[0, 0, 0], [6, 0, 0.8], [8, 4, 1.4], [2, 6, 0.5]], closed: true, curve: 10, tilt: [0, 15, 20, 10] }, { op: "mesh.sweep", name: "rail.i", profile: { rect: [0.05, 0.08], at: [-0.3, 0] }, path: { curve: "via" } }, { op: "mesh.sweep", name: "rail.d", profile: { rect: [0.05, 0.08], at: [0.3, 0] }, path: { curve: "via" } }, { op: "mesh.box", name: "traviesa", size: [0.12, 0.9, 0.06] }, { op: "modifier.add", target: "traviesa", type: "array", along: "via", spacing: 0.5, offset: [0, 0, -0.07] }, { op: "mesh.box", name: "vagon", size: [0.6, 1.2, 0.6] }, { op: "anim.path", target: "vagon", path: { curve: "via" }, speed: 3, loop: true }] },
      { what: "una cadena que cuelga", do: [{ op: "curve.create", name: "cuelga", points: [[-0.5, 0, 1], [-0.25, 0, 0.72], [0, 0, 0.62], [0.25, 0, 0.72], [0.5, 0, 1]], curve: 10 }, { op: "mesh.torus", name: "eslabon", radius: 0.02, tube: 0.005, segments: 20, sides: 10 }, { op: "modifier.add", target: "eslabon", type: "array", along: "cuelga", spacing: 0.032, roll: 90 }] },
      { what: "el ribete del borde de una mesa redonda", do: [{ op: "mesh.cylinder", name: "mesa", radius: 0.5, height: 0.04, segments: 96, at: [0, 0, 0.74] }, { op: "curve.create", name: "borde", from: "mesa", edges: { boundaryOf: "top" } }, { op: "mesh.tube", name: "ribete", path: { curve: "borde" }, radius: 0.006 }] },
    ],
  },
  modifier: {
    summary: "Un modificador es un cambio vivo: la malla de debajo sigue siendo la sencilla, y si ella, la curva o el objeto del que depende cambian, se rehace solo. Van en pila, cada uno sobre lo que deja el anterior, y se cambian cuando haga falta.",
    which: {
      "Repetir": "array: en fila (offset), en corro (around), por una curva (along). mirror: simetría",
      "Cortar y unir": "boolean, que sigue a su herramienta. slice: por planos. imprint: un dibujo o un texto grabado, en relieve o pintado",
      "Cantos y grosor": "bevel, solidify, inset, extrude, wire (una barra por arista: rejas, cestas)",
      "Doblar y dar forma": "curve: con una curva. deform: retorcer, doblar, estrechar, hinchar. lattice: con una jaula de pocos puntos con nombre. wrap: pegar a otra superficie. displace: relieve de verdad",
      "Redondear y arreglar": "subdivision (crease deja aristas vivas), smooth, remesh, decimate, weld",
    },
    order: "El orden cuenta: una boolean antes del bevel sale con sus cantos biselados; un array antes de curve dobla la fila entera. `index` dice dónde se pone y modifier.update { to } lo cambia de sitio.",
    change: "modifier.update { target, type: 'array', count: 12 } cambia solo lo que digas; si hay dos iguales, con index. modifier.apply lo hornea en la malla; con index, hasta ese.",
    faces: "Las caras que hace uno tienen región (bevel, inner, <tag>.side…), y los que vienen detrás pueden elegirlas: { type: 'imprint', tag: 'logo' } y luego { type: 'bevel', edges: { boundaryOf: 'logo' } }.",
    sizes: "Para cambiar las medidas de una figura no hace falta rehacerla: mesh.remake { target: 'pata', height: 0.9 } cambia las que se le dieron al crearla y sus modificadores se rehacen encima.",
    recipes: [
      { what: "un rótulo grabado en una botella, y otro texto después", do: [{ op: "mesh.cylinder", name: "botella", radius: 0.04, height: 0.2, segments: 64, at: [0, 0, 0.1] }, { op: "modifier.add", target: "botella", type: "imprint", outline: { text: "ACEITE", size: 0.02 }, at: [0, -0.04, 0.12], depth: -0.001 }, { op: "modifier.update", target: "botella", type: "imprint", outline: { text: "VINAGRE", size: 0.02 } }] },
      { what: "un cojín a partir de una caja", do: [{ op: "mesh.box", name: "cojin", size: [0.5, 0.5, 0.16] }, { op: "modifier.add", target: "cojin", type: "lattice", points: [3, 3, 2], move: { "top-center": [0, 0, 0.05], "bottom-center": [0, 0, -0.03] } }, { op: "modifier.add", target: "cojin", type: "subdivision", levels: 3, crease: { edges: { boundaryOf: "top" }, amount: 0.4 } }] },
      { what: "un farol de reja", do: [{ op: "mesh.sphere", name: "farol", radius: 0.2, segments: 12, rings: 8 }, { op: "modifier.add", target: "farol", type: "wire", thickness: 0.008 }] },
      { what: "una correa pegada a algo curvo", do: [{ op: "mesh.sphere", name: "torso", radius: 0.2, segments: 48, rings: 24 }, { op: "mesh.box", name: "correa", size: [0.36, 0.01, 0.04], at: [0, -0.2, 0.03], rotate: [0, 20, 0] }, { op: "modifier.add", target: "correa", type: "wrap", onto: "torso", gap: 0.002 }] },
      { what: "un panel hundido con los cantos matados", do: [{ op: "mesh.box", name: "puerta", size: [0.8, 0.04, 2] }, { op: "modifier.add", target: "puerta", type: "inset", faces: "front", amount: 0.12, depth: -0.012 }, { op: "modifier.add", target: "puerta", type: "bevel", width: 0.003, segments: 2 }] },
      { what: "una escalera de caracol", do: [{ op: "mesh.box", name: "peldano", size: [0.9, 0.3, 0.05], at: [0.6, 0, 0.1] }, { op: "modifier.add", target: "peldano", type: "array", count: 16, around: "z", angle: 300, offset: [0, 0, 0.18], center: [-0.6, 0, 0] }] },
    ],
  },
}
/** Con qué otras palabras se pide. */
export const FAMILY_ALIAS: [RegExp, string][] = [
  [/^(curves|curvas?|splines?|rails?|railes)$/, "curve"],
  [/^(modifiers|modificador(es)?|non[ _-]?destructive)$/, "modifier"],
  [/^(components|componentes?|prefabs?|parametric|procedural|furniture|muebles|kinds)$/, "component"],
]
