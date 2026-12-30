# Kulture: guía para agentes

Kulture es un programa de modelado 3D **hecho para que lo manejen IAs**. No tiene botones ni ratón: se le piden
operaciones con datos y contesta con datos. Una persona puede abrir el visor y mirar en directo, pero no edita.

Hay dos formas de leer esta guía: como **agente que modela** (primera mitad) o como **agente que mantiene el
código** (segunda mitad).

## Si vas a modelar

Conéctate por MCP (herramientas `kulture_*`; `kulture connect` lo apunta en los programas de IA que encuentra), por consola
(`kulture <acción> '<json>'`) o por HTTP (`POST http://localhost:7717/api/<acción>` con JSON). Las tres puertas dan lo mismo.
Si el motor no está en marcha, la consola y MCP lo arrancan solos: no hace falta pedir a nadie que lo abra. En una copia del
repositorio, sin instalar, la orden es `node src/cli.ts` en vez de `kulture`, y el puente MCP, `node src/mcp/server.ts`.

`kulture open` enseña a la persona el visor; `kulture update` pone la última versión (`--check`, solo mira). El visor sale en español o en inglés,
según el ordenador; `kulture language es|en|auto` lo cambia. **Habla con la persona, y titula los pasos y nombra las piezas, en su idioma**: es lo que lee.

Ocho acciones:

| Acción | Para qué |
|---|---|
| `help` | Convenciones, flujo y catálogo. `help {topic}` detalla una familia, una operación o un tema (`script`, `variants`, `team`, `copies`, `faces`, `edges`, `cloth`, `materials`, `masks`, `presets`, `lights`, `render`, `look`, `ask`). **Empieza aquí.** |
| `do` | Aplica un **guion** (`script`) o un lote de operaciones (`ops`). Todo o nada; `dryRun: true` lo prueba sin tocar nada; `look: true` devuelve además la imagen. Con `variants` prueba varias versiones a la vez sin tocar la escena, y `keep` se queda con una. |
| `ask` | Consulta en números: `scene`, `object`, `measure`, `select`, `health`, `contacts`, `materials`, `texture`, `lights`, `rig`, `skin`, `history`, `reference` (medir en una foto) `compare` (cuánto falta para parecerse a ella), `critique` (qué delata a la imagen, y cómo arreglarlo), `pixel` (de quién es un punto de la imagen y qué tiene detrás) y `seen` (qué sale por una cámara, qué queda tapado y qué fuera). |
| `look` | Devuelve una imagen. Sin argumentos: hoja con frente, derecha, arriba y perspectiva. Con `camera`, lo que ve esa cámara; con `compare`, la foto de referencia, lo tuyo y las diferencias; con `anim`, los fotogramas de una animación. |
| `history` | `undo` y `redo` (**tus** pasos, aunque otro haya trabajado después), `goto`, `checkpoint`, `restore`, `list`. |
| `render` | La imagen FINAL (trazador de caminos): materiales con sus capas, luces, sombras y reflejos. Devuelve la imagen y números para juzgarla. Tarda segundos. Con `video: true`, un MP4 de la escena en movimiento o de una vuelta alrededor. |
| `io` | `save`, `open`, `new`, `export` (glb, fbx, usdz, obj, stl, 3mf, ply). El glb lleva las texturas horneadas y todo lo que se mueve: la escena entera y cada animación suelta. Los archivos van siempre dentro de `proyectos/`. |
| `session` | **Lo primero si te piden que te conectes**: preséntate con tu nombre; la persona te ve al momento en el visor, con tu color. Con más agentes en el documento, `reserve` protege lo que llevas entre manos y `release` lo suelta. |

Convenciones (no cambian): metros; Z arriba; **-Y es el frente**; +X es la derecha en la vista frontal, es decir,
**la izquierda anatómica de un personaje** (por eso `brazo.l` va en +X, igual que en Blender); ángulos en grados.

Cómo trabajar bien:

1. **Para más de cuatro o cinco piezas, un guion.** `do { label: "Comedor", script: "…", args: { sillas: 6 } }`: un
   JavaScript recortado donde cada operación es una función (`mesh.box("tapa", { size: [1, 1, 0.04] })`) y hay
   variables, bucles, funciones y grupos. `help { topic: "script" }` lo explica con un ejemplo. Se revisa entero
   antes de empezar, así que los fallos de escritura salen todos juntos y no se aplica nada a medias. Un guion o un
   lote por idea, con título: es lo que ve la persona en el visor y lo que se deshace de una vez.
   **Lo que vayas a usar en más de un guion, a la biblioteca:** `do { library: { mano: "function dedo(p, r) { … }" } }` lo guarda en el proyecto y lo tienen todos los demás sin
   volver a mandarlo (en la consola, `kulture run mano.js guion.js`). Y la ayuda, de una vez: `help { topic: ["mesh.loft", "clay", "script"] }`.
2. **Nombra lo que creas** (`name` o `as`). El id sale del nombre y sirve en el mismo lote. Después vale tanto el id como el
   nombre tal como lo escribiste («Caja Fuerte» o `caja-fuerte`).
3. **Coloca por relación, no a ojo:** `on: { object: "torso", side: "top", gap: 0.02 }` o `at` + `anchor: "bottom"`.
4. **Elige caras por descripción:** regiones (`"top"`, `"cuello.side"`), dirección (`"+z"`) o `{ where: "c.z > 0.5" }`.
   Cada operación que crea caras les pone región (`tag`). Evita los índices. Las coordenadas de `where` son
   **locales al objeto** (su malla suele estar centrada en su origen, no en el del mundo).
5. **Simetría:** modela un lado y usa `object.duplicate { mirror: "x" }`, o el modificador `mirror`.
   **Arreglar y retocar una malla:** `mesh.repair { all: true }` es lo primero con un modelo de fuera (si está sano, `healthy`), y `ask { what: "health" }` dice dónde se cruza y qué está dos veces. `mesh.knife` dibuja un corte, `mesh.slide` corre aristas por la superficie, `mesh.rip` abre, `mesh.merge` une puntos, `mesh.quads` pasa de triángulos a cuadros,
   `mesh.separate` reparte en objetos y `object.pivot` cambia el punto sobre el que gira. Muchos objetos se ordenan con `object.collect` (colecciones que se apagan enteras). `mesh.paint` pinta en los vértices, y `mesh.svg` abre un dibujo con sus colores.
6. **Comprueba después de cada bloque:** `look {}` para verlo y `ask { what: "contacts" }` / `health` para medirlo.
   En las imágenes, **magenta = cara vista por detrás** (hueco o normales invertidas).
   `contacts` mide las **superficies**, no las cajas: «tocan» (a menos de `tolerance`, 2 mm por defecto),
   «se atraviesan» (con `volumeCm3` y `zone`, la caja de la zona compartida), `floating` con `nearest` (qué
   tiene más cerca y a cuántos metros: lo que hay que moverlo) y `belowGround` (piezas que asoman bajo el suelo).
   `measure { a, b }` entre dos objetos devuelve también `surface.distance` y los dos puntos más cercanos.
   Lo que flota en grupo (una lámpara con su bombilla) va en `floatingTogether`, con quién se acerca más y a qué.
   Antes de un render bueno, **`ask { what: "critique" }`** dice qué delata a esa imagen como hecha por ordenador, ordenado por
   lo que ocupa: cantos vivos, materiales lisos, colores imposibles, copias calcadas, fotos repetidas, cosas que flotan o
   cortadas por poco, luz de frente. Lo que trae `do` se copia tal cual.
   **¿Dudas entre varios valores? No adivines:** `do { script, variants: [{ name: "fina", args: { r: 0.015 } }, …] }` hace cada
   versión sobre una copia, las enseña en una hoja con el mismo encuadre y las puntúa con `ask` (`compare` si hay foto,
   `critique`, o cualquier otra pregunta). `do { keep: "best" }`, o el nombre, aplica una en un solo paso.
7. **Si un error llega, léelo:** trae `hint`, a menudo con «¿Quisiste decir…?», y un `example` correcto.
8. Antes de un cambio arriesgado, `history { action: "checkpoint", name }`.
9. `io new` y `io open` **se niegan si hay cambios sin guardar** (el documento es de todos los agentes). Guarda
   antes, o usa `force: true`: se guarda una copia en `proyectos/autoguardado/` y sigue.
10. **Si no eres el único agente:** `session { reserve: "personaje", why: "le hago las manos" }` antes de tocarlo. Nadie más podrá
   cambiar eso, ni lo que cuelga de ello, ni sus materiales; mirarlo y copiarlo, sí. `session { release: true }` al acabar (o
   sola, al cuarto de hora sin señales tuyas). `history { action: "undo" }` deshace solo lo tuyo.
11. **Trescientas copias, una línea.** Desde ocho, las copias de algo salen juntas en todas las respuestas, con sus ids en un
   rango (`roca.2..301`), la caja que las abarca y el tamaño de la menor y de la mayor. Ese rango vale después como objetivo,
   igual que `"roca.*"` o una lista: `object.transform { target: "roca.2..40", move: [0, 0, 1] }`. Una operación de un solo
   objeto (`mesh.bevel`, `modifier.add`…) se hace en cada uno. Una a una: `ask { what: "scene", each: true }`.
   `help { topic: "copies" }`. Repite sin miedo: mil copias pesan como una.

**Dónde queda lo que creas.** Las figuras básicas y el texto se colocan por su **centro**. Las piezas dibujadas
(`mesh.lathe`, `mesh.tube`, `mesh.shape`, `mesh.sweep`, `mesh.loft`) se colocan por su **propio [0, 0, 0]**: el
origen de las coordenadas con las que las has dibujado. Con `anchor: "bottom"` (o `top`, `center`…) `at` lleva ahí
ese punto de su caja. `at`, `on` y `rotate` son siempre del **mundo**, también con `parent`; sin sitio, la pieza nace
en el origen del padre. Colgar algo de otra cosa, soltarlo o cambiarlo de padre nunca lo mueve. Una copia
reflejada (`mirror`) tiene su eje en el sitio reflejado: el pomo de la puerta derecha gira sobre el suyo. En un bucle, copiar
algo con su mismo nombre (`object.duplicate("ficha", { name: "ficha", move: [i, 0, 0] })`) copia siempre la primera.

**Antes de modelar, mira si ya está hecho:** `component.create { kind: "chair", args: { slats: 5 }, at }` pone una silla a tamaño real, con sus
cantos matados y sus materiales. Hay muebles, puertas, ventanas, habitaciones, escaleras, barandillas, columnas, engranajes, tornillos… con sus
parámetros (`help { topic: "component" }`). Y lo que vayas a repetir o a retocar, hazlo tú como componente: `component.create { name, script }` es un
guion que se queda en la escena; `component.update { target: "silla*", args: { alto: 1 } }` lo rehace en su sitio, sin perder lo que se haya
movido, pintado o colgado de él.

Dos formas de modelar, según lo que hagas:

- **Duro** (objetos, armas, armaduras, máquinas, edificios): figuras básicas, edición de malla, **booleanas y
  biseles**.
  1. Bloquea con figuras básicas (`mesh.box`, `mesh.cylinder`, `mesh.lathe`, `mesh.tube`) y edítalas
     (`mesh.extrude`, `mesh.inset`, `mesh.slice`). Lo que tiene un perfil se **dibuja**: `mesh.shape` da grosor a una
     silueta con agujeros, `mesh.sweep` lleva un perfil por un camino (molduras, marcos), `mesh.loft` une secciones
     distintas (patas, botellas) y `mesh.text` escribe. `help { topic: "mesh.shape" }` enseña cómo se da una silueta:
     rectángulo redondeado, polígono, estrella, puntos o las órdenes de un trazado SVG (`draw`).
  2. Combina sólidos con `mesh.boolean`: `difference` taladra, ranura o vacía (la herramienta es un sólido con la
     forma del hueco); `union` funde piezas sin dejar caras interiores; `intersect` deja lo común. El resultado
     siempre es un sólido cerrado y devuelve el volumen antes y después. **Las caras que vienen de la herramienta
     quedan en regiones `<id o tag>.<región>`** (`taladro.side`, `ranura.bottom`): úsalas después para pintar o
     biselar. Si la herramienta no toca al objetivo, el error dice a qué distancia está.
  3. Mata los cantos vivos con `mesh.bevel`: `segments: 1` es un chaflán, 3 o más un canto redondeado. Sin `edges`
     bisela todas las aristas vivas. **Las aristas se eligen por descripción** (`help { topic: "edges" }`):
     `"sharp"`, `{ between: ["top", "front"] }`, `{ boundaryOf: "taladro.side" }`, `{ where: "m.z > 0.02" }`.
     Compruébalas con `ask { what: "select", object, edges }` o `look { highlight: { object, edges } }`. Donde la
     anchura no cabe (aristas cortas, caras estrechas) el bisel se afina solo ahí y lo avisa en `warnings`.
  4. **Lo que puedas necesitar cambiar, como modificador** (`modifier.add`; `help { topic: "modifier" }`): la malla de debajo
     sigue siendo la sencilla y `modifier.update` cambia un número sin rehacer nada. Con `type: "boolean"` el corte queda vivo: mueve
     la herramienta y se mueve con ella; puesto antes que un `bevel` (`index: 0`), sale con los cantos biselados. También repiten
     (`array`: en fila, en corro o por una curva), doblan (`curve`, `deform`, `lattice`), pegan a otra superficie (`wrap`), hacen
     rejas (`wire`)… Y las medidas con las que hiciste una figura se cambian con `mesh.remake { target: "pata", height: 0.9 }`.
  5. `mesh.bridge` une dos caras o dos huecos de la misma malla: un asa, un cuello, un codo o, tras `mesh.inset` en las dos
     caras opuestas, un agujero pasante. `mesh.loopcut` corta en anillo desde una arista: `{ edges: { near: [x, y, z] } }`.
     `mesh.dissolve` funde caras coplanares (útil tras triangular o importar).
  6. `mesh.imprint` marca un dibujo o un texto en cualquier superficie, plana o curva: con `depth` lo graba (negativo) o lo
     resalta; sin él deja una región para pintarla. Las juntas de un panel son una raya con grosor: `{ line: [[x, y], …], width }`.
  7. Lo que va por una línea (cables, raíles, molduras, vallas, cadenas, correas) sale de una curva con nombre: `curve.create` y
     después `path: { curve: "via" }` en `mesh.tube` o `mesh.sweep`, `along: "via"` en los modificadores `array` y `curve`, o
     `anim.path`. Si la curva cambia, todo la sigue. `help { topic: "curve" }`.
  Orden recomendado: primero todas las booleanas, después los biseles, al final los materiales por región.
  Ejemplos: [examples/demo-soporte.ts](examples/demo-soporte.ts) (un soporte de rodamiento, cuatro agentes) y
  [examples/demo-guerrero.ts](examples/demo-guerrero.ts).
- **Orgánico** (cuerpos, caras, criaturas): **arcilla y escultura**.
  1. `clay.create` con piezas redondeadas que se funden (esfera, elipsoide, cápsula, caja, cilindro, toro), cada
     una con `name`. Con `mirror: "x"` solo describes un lado. `mode: "subtract"` excava (cuencas, boca).
     **Dedos, brazos, piernas, cuellos y colas, con `limb`,** no con una fila de cápsulas: una curva por los puntos con su medio ancho
     (`radius`), lo que sale hacia `facing` (`front`) y hacia el otro lado (`back`) en cada uno. Y lo que deba unirse a un sitio y no a lo
     de al lado (un dedo a la palma), en un `group` con `joint: { at, radius, blend }`.
     **Una mano o un pie que se vean de cerca: `help { topic: "hands" }`** (medidas, orden, piel, y `mesh.nail` para las uñas).
  2. Ajusta mientras siga siendo arcilla: `clay.add`, `clay.update { part, set | move }`, `clay.remove`. Es barato
     y no rompe nada: mira (`look`) y corrige proporciones aquí, no después.
  3. `clay.bake { resolution }` la convierte en malla de quads. **Cada pieza queda como región** con su nombre
     (las reflejadas, `<nombre>.mirror`), así que `faces: "cuerno*"` sirve para materiales o deformaciones.
  4. Detalle con `sculpt.stroke` (draw, inflate, smooth, flatten, pinch, crease) y `sculpt.grab`. Los caminos van
     en coordenadas del mundo y se pegan solos a la superficie; `strength` es la altura en metros y es un tope
     (los trazos no se acumulan por encima). `symmetry: "x"` repite el trazo al otro lado.
  Ejemplo: [examples/demo-criatura.ts](examples/demo-criatura.ts) (tres agentes sobre la misma arcilla).

**Detalle natural.** Es lo que separa una maqueta de una foto, y cuesta una línea por cosa:

- **Relieve de verdad:** `mesh.displace { target, mask: { noise: { size: 0.1 } }, height: 0.01 }` empuja la
  superficie con las mismas máscaras que los materiales. `detail` afina la malla. Bultos, grietas, estrías y grano, de una vez en `layers`:
  se suman; uno detrás de otro, las paredes de las grietas se cruzan. `where` dice dónde actúa cada uno.
- **Un suelo que se pisa:** `mesh.ground { heights: { cell, rows | file }, path, finest: 0.006, relief: [{ kind: "chips", size: 0.05, height: 0.01, where: { tilt: [30, 50] } }], marks: { hielo: […] } }` saca de un mapa de
  alturas (a centímetros o a metros) una malla fina junto a `path` y basta lejos, con lo que un mapa no tiene: ondas de viento, cantos rotos, estrías, terrones, pisadas (`prints`). `where` dice dónde, por la forma: `tilt`, `hollow`, `crest`, `near`…
  `crisp` aviva los cantos de un mapa blando. De pie (`rotate: [90, 0, -90]`) hace una pared de roca. Las montañas de lejos, con `mesh.terrain`. `detail: [{ path, size }]` afina además otros sitios que se ven de lejos (la senda de enfrente) sin tocar lo de en medio. `heights.finer` suma encima mapas más finos en un trozo (lo que se dibuja a mano donde se mira de cerca) y `{ kind: "map", map }` hace de un dibujo una marca.
- **Marcas:** `mesh.mark { target, mark: "musgo", mask }` calcula una máscara en los vértices y la guarda; `{ mark: "musgo" }` la usa en cualquier capa, gratis en el render.
- **Montañas:** `mesh.terrain { area, ridges: [{ points: [[x, y, z], …], slope: 50 }], near, faces }` las hace a tamaño real desde sus crestas, con barrancos, estratos y nieve; la nieve va en una
  marca que lee el material (`mask: { mark: "nieve", breakup: 0.6 }`). `near` es desde dónde se mira: ahí van los triángulos.
- **Repartir:** `object.scatter { source: ["piedra", "seta"], on: "suelo", count: 200, spacing: 0.1 }` pone copias que
  no se montan, apoyadas en la superficie, con tamaño y giro variados. `mask` dice dónde. Miles de cosas pequeñas, con `join: true`: una sola malla, que se rueda mucho más deprisa.
- **Menos caras, o caras nuevas:** `mesh.decimate { target: "estatua", faces: 5000 }` (o `ratio`, o `error` en metros)
  aligera lo importado y lo esculpido, respeta regiones, bordes y texturas, y dice en `moved` cuánto se ha apartado la
  superficie. Si con tan pocas se rompiera, se para antes y lo dice. `mesh.remesh { target, size }` rehace la piel con cuadros parejos, funde lo que se cruza y tapa huecos:
  úsalo antes de esculpir o deformar algo hecho de piezas.
- **Que caiga solo:** no calcules la altura ni el ángulo de nada que descanse sobre otra cosa. `object.drop { target:
  "libro" }` lo suelta con su peso hasta que se queda quieto; `push` y `spin` lo lanzan (una silla volcada) y un grupo
  cae como una pieza. `object.pile { source: ["manzana", "pera"], into: "frutero", count: 14 }` llena un recipiente;
  con `on` y `at` hace un montón, y con `arrange: "stack"` una pila de libros o de platos. Lee `on` y `tilt` en la
  respuesta: sobre qué quedó cada cosa y cuánto se inclina. Con `start: 2` la caída se ve en la escena desde ese segundo
  (una pelota que bota, fruta que se echa en un cuenco, una taza que se le cae a quien la lleva).
- **Fibras:** `mesh.strands { on: "terreno", density: 9000, length: 0.06 }` da césped, pelo de alfombra o pelaje en
  una sola malla.
- **Tela:** `cloth.cover` (manteles, mantas), `cloth.curtain`, `cloth.cushion` y `cloth.simulate` para lo demás. El
  tejido (`silk`, `linen`, `velvet`…) decide cómo dobla. Choca con lo que tenga cerca y se queda quieta sola. Si
  avisa de que sobran caras, `cloth.simulate { faces }` las quita donde no se nota.

**A partir de una foto o un dibujo.** No lo hagas a ojo: Kulture mide la foto, encuentra desde dónde se hizo y dice en
centímetros qué falta. `help { topic: "reference" }`.

1. **La foto, en una cámara:** `camera.match { image: "silla.png", view: "front", height: 0.9 }` para un alzado, o
   `{ image, azimuth: 30, elevation: 15, height: 0.9 }` para una foto con perspectiva (los ángulos, a ojo). `height` o `width`
   es lo que mide el objeto de verdad.
2. **Mira qué ha entendido que es el objeto,** siempre: `look { reference: true }` enseña la foto y el recorte con una
   cuadrícula de 0 a 1. Si coge de más o de menos, `camera.match { id, subject: { inside: [[x, y]], outside: [[x, y]] } }`
   (un punto vale por toda su zona y se suma a lo dicho) o dibuja el contorno a ojo, `subject: { outline: [[x, y], …] }`.
3. **Mide antes de modelar:** `ask { what: "reference", at: [[0.3, 0.2], [0.7, 0.2]], rows: 12 }` dice dónde cae cada punto en
   la escena, de qué color es y el ancho a cada altura (un perfil de torno, casi hecho).
4. **El contorno de la foto ya es un dibujo:** `mesh.lathe { profile: { photo: "foto" } }` saca un jarrón o una pata torneada (con
   `side: "left"` si al otro lado hay un asa) y `mesh.shape { outline: { photo: "foto" }, depth: 0.02 }` una placa con sus
   agujeros, a su tamaño y en su sitio. `crop` coge solo un trozo. En `mesh.sweep` (`profile`) y `mesh.loft` (`outline`)
   hace de sección, centrada en su recorrido.
5. **Modela lo grande y afina la cámara** con `camera.match { id }`: ahora se ajusta a tu modelo, aunque aún esté mal.
6. **`look { compare: true }`:** nota de 0 a 100, `zones` (dónde sobra o falta, en metros) y `fixes`, operaciones listas para
   copiar en `do`, probadas una a una. Hazlas y vuelve a comparar. `render { compare: true }` compara también color y luz.

**La escena en el tiempo** (puertas, cámaras, luces, cosas que se cogen y se dejan). No se ponen claves: se dice qué hace cada
cosa y de qué segundo a cuál. `help { topic: "animation" }`.

1. **De un segundo a otro:** `anim.tween { target: "puerta", turn: 100, pivot: "left", start: 0.5, end: 1.6 }`. Mover (`move`, `to`,
   `on`: encima de algo, y se levanta lo justo para no atravesarlo), girar (`turn`), crecer (`scale`), mirar (`lookAt`), aparecer
   (`visible`) o cambiar un valor (`power`, `color`, `lens`, `focus`; de un material, con `material` en vez de `target`). `ease`,
   `repeat`, `back`, `loop`, `arrive` (del revés: acaba como está en la escena), `stagger`.
2. **Por un camino:** `anim.path { target, path: [[x, y, z], …], speed: 1.2 }`, a velocidad constante y con el frente por delante.
   Con `soft: [2, 1.5]` arranca y frena en esos segundos.
3. **Cogido de algo:** `anim.hold { target: "taza", by: "bandeja", start: 1, end: 3 }` va con ello y se queda donde lo suelte.
4. **La escena de partida no cambia:** cada movimiento guarda solo su cambio, así que el objeto se recoloca, se cuelga de otro o
   se copia y se sigue moviendo igual. Los movimientos de un objeto se suman; repetir un `name` lo sustituye; `anim.delete` lo quita.
5. **Míralo y compruébalo:** `look { times: 6 }` es una hoja de seis instantes con los números que cambian; `ask { what: "motion" }`
   dice en `problems` qué salta, qué se atraviesa, qué se hunde o acaba en el aire, y en qué segundo. `look`, `ask` y `render`
   admiten `time`: la escena en ese segundo.
6. **Lo que cambia de forma** (`help { topic: "soft" }`): `soft.drop { target, like: "jelly", record: true }`, algo blando que cae; `cloth.flag { wind }`, una bandera; `cloth.cover { record: true }`, un mantel que se posa.
7. **Sonido** (`help { topic: "sound" }`): `sound.foley {}` pone los pasos y los golpes de lo que se mueve; `sound.add { make: "rain" }` o `{ file: "sonidos/musica.wav", gain: -14 }`, lo demás;
   `sound.design { like: "clash" }` o `{ layers: [{ hit: "sword", with: "shield", force: 0.9 }, …] }` (`help { topic: "sfx" }`), cualquier efecto que haga falta: contesta lo que se oye y avisa si suena a hecho con cuentas;
   `anim.say { voice }`, una voz grabada casada con la boca. `ask { what: "sound" }` dice en números qué se oye, y `look { sound: "choque" }` lo dibuja. Va en el vídeo.
8. **Letras** (`help { topic: "titles" }`): `title.add { text, start, duration }` pone un rótulo; `title.subtitles {}`, los subtítulos de lo que dicen los personajes (`{ words: 3, lit: "#ffd23f" }`, como en los vídeos cortos).
9. **Y en vídeo:** `render { video: true, quality: "preview" }` es el ensayo, en segundos; `render { video: true }`, el bueno, que va por su cuenta: devuelve un `job`
   y se le pregunta con `render { job }`. Si nada se mueve, da una vuelta alrededor (`video: { turntable: 360, seconds: 6 }`). `problems` dice qué falla y en qué
   segundo, lo que se mueve deja estela (`shutter`), y `render { job, times: { from, to } }` enseña ese trozo de cerca. `video: { cuts: [{ at: 2.5, camera: "detalle" }] }` cambia de cámara, y `video: { join: [{ file: "planos/01" }, …] }` monta una película con planos ya rodados y el sonido de la escena. `help { topic: "video" }`.

**Cualquier cosa con claves** (`help { topic: "anim" }`): `anim.keys` le pone claves a un valor (`position`, `bevel.width`, `imprint.turn`, el argumento de un componente; `set: { "position.z": 2 }` para un solo eje). `anim.drive { target: "rueda", set: { "rotation.y": "travel('coche') / 0.3 * 57.3" } }` lo saca de una cuenta, y `{ time: "time / 2" }` es la cámara lenta de
esa cosa. `anim.rule` hace que algo siga, mire, no se pase de un sitio o vaya por una curva; `anim.shake` tiembla. Para retocar lo que ya hay, `anim.edit`: menos claves con un error máximo en metros (`simplify`), sin temblor (`smooth`), claves en medio sin que cambie nada (`insert`). Las curvas se ven con `look { curves: true }`.

**Personajes que hacen cosas** (`help { topic: "acting" }`). Una orden cada una, sin claves; devuelven los segundos en que pasa todo y
van una detrás de otra si no dices `start`:

1. **Ir:** `anim.walk { target: "ana", to: "mesa" }` (un punto, un objeto, `{ object, side }`). Sube y baja escaleras y cuestas sin decirle nada (`climbs` cuenta los tramos). Rodea lo que haya en medio, se gira si hace
   falta, y se para delante mirándolo. `run`, `change: [{ at: 3, run: true }]`, `path`, `face`. Si no cabe por ningún sitio, el error dice
   lo más cerca que llega. A quien no tenga pasos se le hacen a sus medidas (también a un perro).
2. **Coger, llevar y dejar:** `anim.carry { target: "taza", by: "ana", on: "estanteria" }`: anda hasta ella, se inclina o se agacha, la coge
   (con las dos manos si es grande) y la deja en un hueco libre. Sin `on` ni `to`, se queda con ella.
3. **Tocar, mirar, señalar,** también mientras anda: `anim.pose { target: "ana", bones: { "mano.r": { reach: "puerta" }, cabeza: { lookAt:
   "puerta" } }, start: 1, until: 2 }`. Si no llega, el cuerpo ayuda, con los pies quietos; `null` suelta.
4. **Dedos:** `rig.fingers { target: "ana" }` los busca en la malla y les pone huesos (si es una manopla, `count: 5`). Desde entonces la mano se cierra
   sola sobre lo que coge, y hay gestos: `anim.pose { bones: { "mano.r": { hand: "point" } } }` (`fist`, `thumb`, `victory`, `open`… o dedo a dedo).
   `hand: { on: "pomelo" }` los cierra hasta tocar algo **sin mover la mano**; con `rig.pose`, en una postura quieta.
5. **Cabeza y pelo de personaje**: `head.create` (medidas en mm, todos sus gestos, lista para un primer plano) y `hair.create` (mechones por curvas; con el mismo `segments`, dos peinados casan y se pasa de uno a otro con `morph.make { from }`). Un personaje, un decorado y un objeto se hacen en su archivo y se juntan con `object.append { file: "ana" }`.
5. **Cara** (`help { topic: "face" }`): `rig.face { target: "cabeza" }` le da boca, dientes, párpados y gestos a una cabeza con dos ojos; `anim.face { mood: "happy" }` le pone una
   cara y `anim.say { text: "Hola" }` la hace hablar (devuelve cuándo dice cada palabra). Una animación con `add: true` se suma a lo de debajo en vez de taparlo.
6. **Hacer algo con intención:** `anim.act { target: "ana", do: "sit", on: "silla" }` (sentarse, acostarse, subirse, saludar, celebrar…; encadena varias) y `anim.use { target: "puerta", by: "ana" }` (abrir, cerrar, empujar, pulsar): va hasta allí, lo hace y se queda como toca. `help { topic: "anim.act" }` da la lista.
7. **Míralo:** `look { times: 6, focus: "ana" }` va con el personaje, y `ask { what: "motion" }` dice si patina, si no llega o si atraviesa algo.

**Esqueleto y animación** (para mover un personaje o una pieza articulada). Nadie escribe ángulos ni pinta pesos:
`help { topic: "characters" }`.

1. **Esqueleto ajustado a la malla:** `rig.create { template: "biped", fit: "cuerpo", bind: ["cuerpo"] }`
   (también `quadruped` y `chain` para colas, tentáculos o cuerdas, o `bones` con cabeza y punta en el mundo).
   Devuelve dónde quedó cada hueso; corrígelos con `rig.edit` (`set`, `add`, `remove`, `symmetrize: "l"`).
   Los pesos los deduce el motor; las piezas que no se doblan se atan a un hueso con
   `rig.bind { mode: "rigid", bone: "mano.r" }`. La malla pasa a ser hija del esqueleto.
2. **Compruébalo:** `look { bones: "names" }` dibuja los huesos (`.l` naranja, `.r` azul, centro amarillo) y
   `ask { what: "skin", object }` dice qué mueve cada hueso y qué pasa al doblar cada articulación 60°.
3. **Posa con intenciones,** en coordenadas del mundo: `rig.pose { target, bones: { "brazo.l": { aim: [0, -1, 0] },
   "mano.r": { reach: [x, y, z] }, cadera: { move: [0, 0, -0.1] } }, pin: ["pie.l", "pie.r"] }`. `reach` lleva la
   PUNTA del hueso a un punto (la mano con el brazo entero; el tobillo: reach en la pierna) y codo y rodilla buscan
   solos una postura natural; `pole` solo si quieres otra. `pin` deja esos huesos donde estaban mientras el resto se
   mueve. Lee la respuesta: dice dónde quedó cada hueso y avisa si algo no llega.
   Bípedos y cuadrúpedos nacen con **límites de giro**: lo que se pasa se queda en el tope y se avisa.
   `limits: false` los salta; `rig.limits` los cambia o se los pone a un esqueleto propio o antiguo.
4. **Anima con poses clave:** `anim.create { name: "andar", duration: 1 }`, posa, `anim.key { clip, time }`;
   `flip: true` pone la pose volteada (la otra mitad de un paso). `rig.save` guarda poses con nombre. El movimiento
   pasa por las claves sin pararse (`ease: "flow"`); `smooth` se para en todas.
   **Si pisa, `anim.plant { clip }`:** encuentra solo qué pie pisa y cuándo, lo lleva al suelo y lo clava. Rueda del
   talón a la punta sin resbalar, y te dice a cuántos m/s va el suelo (para mover el personaje en un juego). Para un
   paso bastan cuatro claves: contacto, paso (el otro pie en alto) y sus volteos. `anim.key { pin: ["mano.l"] }` deja
   apoyado cualquier otro hueso hasta la clave siguiente.
5. **Mira el movimiento:** `look { anim: { clip: "andar", frames: 8 }, view: "right" }` da los fotogramas con la
   misma cámara y, en números, dónde están manos, pies y cabeza, el punto más bajo de la malla en cada instante
   (negativo = se hunde en el suelo) y cuánto resbala cada pie al pisar (`feet`). El visor también lo reproduce.
6. **Gestos y músculos (formas clave):** `morph.make { target: "cabeza", morph: "sonrisa", ops: [{ op: "sculpt.grab", … }] }`
   los esculpe sin tocar la malla neutra; `morph.set { weights: { sonrisa: 0.6 } }` los mezcla (de -1 a 2);
   `morph.edit` los parte en `.l` y `.r`, los refleja o los ata a un hueso (`drive`). `anim.key` los guarda con la pose.
   La cabeza de las plantillas es rígida (`rigid: true`): la cara gira entera. En un esqueleto propio, pídelo tú.
7. Si después editas la malla o los huesos, el vínculo se rehace solo (lo dice en `warnings`). Las ediciones de
   malla trabajan sobre la forma en REPOSO; `object.join` deja el resultado sin vínculo.
   Ejemplo: [examples/demo-esqueleto.ts](examples/demo-esqueleto.ts).

**El acabado** (después de modelar): materiales con textura, luces, cámara y la imagen final.

1. **Las texturas son recetas, no imágenes.** Un material es PBR más una pila de CAPAS; cada capa cambia
   propiedades (`set`) donde dice su máscara (`mask`): ruido, celdas, rayas, anillos de madera, degradado, cantos
   (`edges`), huecos (`cavity`), orientación (`facing`), regiones… Se evalúan en 3D sobre el objeto: no hay UV
   que colocar ni costuras. `help { topic: "materials" }` y `"masks"`. Una mancha, una vena o una arruga en su sitio: la máscara `spot`,
   con los puntos pegados antes a la piel, `onto("brazo", curve(pts, 6), { local: true })`. Arrugas y estrías en una dirección: `noise` con `stretch` y `along`.
   Lunares, poros o remaches pintados: `cells: { mode: "dots", size, radius, vary }` (con `soft: 1`, un hoyito; con `jitter: 0`, en filas).
2. **Lo rápido:** `material.create { name, preset: "painted-metal", color: "#2c5aa0", wear: 0.5, dirt: 0.3 }`.
   `preset` parte de un material hecho (`help { topic: "presets" }`); `wear` desgasta los cantos y `dirt` ensucia
   los huecos, con cualquier material. Para afinar: `layer.add`, `layer.update`, `layer.remove`.
   **Con fotos reales** se llega antes a algo creíble: `io { action: "library", query: "oak floor" }` enseña miniaturas de
   Poly Haven con su medida, `io { action: "fetch", id }` la descarga y `material.create { name, photo: id }` la pone a
   su tamaño, sin UV. Vale también una imagen tuya dentro de `proyectos/`. `material.decal { target, image, facing }`
   pega una etiqueta, un cuadro o una pantalla. `help { topic: "photos" }`.
   **Una pantalla en marcha:** `material.decal { target: "tele", image: { video: "tele/programa.mp4", start: 1.5, loop: true }, facing: "-y", size: "fit", glow: 3 }`
   enseña en cada segundo su fotograma (también desde una carpeta de imágenes numeradas) y alumbra la habitación con él; `anim.tween { material, glow: 0 }` la apaga (y también lo que brilla pintado en una capa).
   **Muebles, plantas y objetos ya hechos:** `io { action: "library", kind: "model", query: "armchair" }`, `fetch` y
   `object.import("ArmChair_01", { at: [1, 0.5, 0], rotate: [0, 0, 30] })`. Llega a escala, con Z arriba, el frente
   hacia -y, sus piezas (colgadas unas de otras como en el archivo), sus fotos y las hojas recortadas; después es un objeto como los demás. Sirve también para un
   `.glb`, `.gltf`, `.fbx`, `.obj`, `.stl`, `.3mf` o `.ply` dentro de `proyectos/`. Modela tú lo que importa y trae lo que acompaña.
   **Un personaje ya hecho** (un GLB con esqueleto) entra con sus huesos, sus pesos y sus animaciones; sus huesos se llaman como los de
   aquí (`mano.r`, `cabeza`) y le valen `anim.walk`, `anim.carry` y `anim.pose`. `anim.walk { clip: "Walk" }` anda con la suya, y
   `anim.copy { target: "ana", from: "zorro" }` se la pasa a otro personaje, aunque midan distinto.
3. **Los tamaños van en metros** (`size: 0.02` = rasgos de 2 cm; no es la «escala» de Blender) o en `"auto"`
   (relativos al objeto). `coverage: 0.3` hace que una máscara cubra el 30 % de la superficie: no hay que
   adivinar umbrales. `height` es relieve de sombreado en metros (0.0005 = medio milímetro), y `fill: 1` llena el de debajo y lo deja liso: charcos. `set.color` admite una
   lista de colores: una rampa que recorre la máscara. `pieces` corta el material en tablas, losas o partes, cada una
   con su veta y su tono; `{ by: "object", vary: 0.2 }` da a cada copia el suyo, y `colors: [...]`, un color de una paleta. `help { topic: "materials" }` lista lo demás: barniz, terciopelo, translucidez, piel, veta
   del reflejo, vidrio de color o que separa los colores (`dispersion`) y láminas finas de pompa, aceite o acero calentado (`film`).
4. **Comprueba en números:** `ask { what: "texture", object }` da el color medio y la superficie que cubre cada
   capa, con avisos («no se ve», «tapa todo»). El visor enseña las texturas (las hornea solo, en segundo plano);
   `look` pinta capas, fotos y etiquetas con luz de taller; reflejos, vidrio y luz de verdad, en `render`
   (`render { material: "id", quality: "preview" }` lo enseña en una bola y un cubo).
5. **Estudio en un paso:** `scene.studio { target, backdrop: "#1f3a5f", azimuth: 30, elevation: 20 }` pone el
   fondo, el suelo que recoge sombras, la cámara encuadrada y tres luces montadas para ESA vista. Se puede
   repetir. Piezas sueltas: `light.rig`, `light.create`, `camera.frame`, `scene.environment`, `scene.set`.
6. **Las luces se piden por nivel, no por vatios:** `level: 1` = bien iluminado en el punto al que apunta,
   `0.3` = relleno, `2` = muy fuerte. Se colocan con `at` + `lookAt` o con `target` + `azimuth`/`elevation`
   (mismo convenio que `look`). `ask { what: "lights" }` lo lista todo.
7. **`render {}`** da la imagen final (con `time`, la de ese segundo; con `shutter: 0.5`, lo que se mueve deja estela). Empieza con `quality: "preview"` para comprobar encuadre y luz; `normal`
   al final. Lee `info`: exposición usada, luminancia, % quemado, ruido, cuánto ocupa el sujeto y avisos con la
   corrección. `render { reuse: true, exposure: 0.5 }` vuelve a revelar sin trazar. Si tarda más que `wait`,
   devuelve `status: "running"` y un `job`: se pide después con `render { job }`. Con `samples` fijas se hacen todas, tarden lo que tarden.
   **Mira los detalles a tamaño real antes del render final:** `render { width: 1600, crop: [0.4, 0.3, 0.6, 0.5] }` hace solo ese trozo, igual que saldría en la imagen entera. Para ver solo cómo encajan dos cosas, `look { camera: "cam", crop: [0.4, 0.3, 0.6, 0.5] }`, al momento.
   Unas motas o una gota que en pequeño parecen bien pueden tener cantos o no brillar.
   **¿Anime o cómic?** `render { drawn: true }`: sombras planas de color exacto y línea de tinta, en décimas de segundo. Cada material dice su sombra y su tinta (`drawn: { shade, ink }`) y `scene.set { drawn: { sun, ink } }`, la luz y la línea. En movimiento, `video: true`: el personaje va a doses y la cámara a 24.
   El `finish` (foco, luz que se derrama, difusión, viñeta, grano) es la mitad del aspecto. `help drawn`.
   **¿Como el fondo de una película de anime?** Lo mismo con `paint`: `scene.set { drawn: { paint: { sky: { clouds: […] }, haze } } }` pinta cielo, nubes, agua, bruma y viento. Color por punto con `mesh.build { colors }` y miles de matas con `object.plant`. `help paint`.
8. **De estudio a foto:** `scene.environment { preset: "sky", … }` pone un cielo de verdad con su sol, o un HDRI
   (`help { topic: "lights" }`); la cámara tiene `lens`, `fstop` y `focus` (qué objeto queda nítido), y `bend: "action"` para la lente curva de una cámara de acción; `render` admite
   `aspect`, `bloom`, `vignette`, `warmth`, `contrast` y `saturation`; `vivid` libra de esa rebaja a los colores ya puros (una tela naranja) y `lift` levanta
   los negros como una cámara de verdad. La curva por defecto es AgX, como en Blender;
   `tone: "neutral"` deja el color exacto del material.
9. **Luz con dibujo:** `light.create { type: "sun", pattern: "blinds" }` echa la sombra de una persiana sin modelarla (hojas, ramas, ventana, tu imagen…); al aire libre, `scene.environment { preset: "sky", sunPattern: "leaves" }`. Un relleno para un personaje que no aclare lo de alrededor: `only: ["ana"]`. Una luz de relleno que no deba tocar lo de detrás lleva tope: `reach: 1.2`, en metros.
10. **Ropa** (`help { topic: "clothes" }`): `cloth.wear { on: "ana", garment: "shirt" }`, y después `trousers`, `skirt`, `dress`, `jacket`, `socks` o `gloves`. De dentro afuera; sigue al cuerpo al moverse.
   **Que se arrugue de verdad al moverse** (la manga de un codo que se dobla, visto de cerca): `cloth.simulate { target, record: true, moving: true, start, seconds, against, hold, cut, pin: [{ faces, on: { on: "huesos", bone } }] }`; después, `cloth.attach` le cose botones y pespuntes.
   Lo que no es una prenda corriente (cuello, solapa, fajín, faldón, capa, armadura): `cloth.panel { rows, on, trim, stitch, folds }`, por filas de puntos, con ribetes y pespuntes; y `rig.bind { like: "cuerpo" }` para que siga a la piel sin atravesarla.
10. **Líquidos** (`help { topic: "liquids" }`): `fluid.fill { in: "copa", like: "wine", level: 0.45 }` llena un recipiente con la forma exacta de su hueco; `fluid.pour { into: "copa", from: "botella", like: "wine", level: 0.4 }` lo echa a la vista; `fluid.slosh { in: "copa" }` hace que se mueva con su recipiente, después de animarlo, y con la cuchara o el hielo que se mueva dentro. Para servir de una jarra: llénala, inclínala con `anim.tween` y `fluid.pour { from: "jarra", into: "copa" }`.
    `fluid.splash { from: "copa", throw: [2.5, 0, 1.2], slow: 10 }` lo revienta en el aire, a cámara lenta si se quiere: `burst: "all"` (un globo de agua) o `"up"` (una corona), `cut` (un tajo) o `throw`. Tarda décimas de segundo.
    `fluid.dew { on: "copa", amount: 0.35 }` la llena de gotas por fuera, como recién sacada de la nevera; también vale para una fruta lavada o una hoja con rocío.
11. **Imágenes a medida** (`help { topic: "unwrap" }`): `uv.project { target: "lata", from: "cylinder", faces: "side", fill: true }` pone la etiqueta de una lata; `uv.unwrap` despliega lo demás sin deformarlo; se mira con `look { mode: "uv", focus }`.
11. **Física** (`help { topic: "physics" }`): `object.drop { target, record: true }` con `joints` (bisagras, cadenas, cuerdas), `shatters` (se rompe al chocar) y lo que se mueva por su cuenta, que empuja; `mesh.shatter` parte algo en trozos que casan.
11. **Partículas** (`help { topic: "particles" }`): `particles.emit { look: "sparks", at, toward, start }` echa chispas, y también `confetti` o `debris`; `dust`, `snow`, `rain`, `leaves`, `petals`, `ash`, `embers` y `fireflies` no paran y llenan lo que se ve. Con `piece`, cualquier malla tuya. Chocan, botan y se posan. Para un juego, `ask { what: "object", id }` da los números de su emisor, también los de Roblox.
11. **Aire:** en un exterior grande, `scene.aerial { visibility: 40000 }` da distancia a montañas y ciudades (y `clouds: 0.3` en el cielo, cirros); `scene.fog { visibility: 25 }` pone niebla y, con ella, haces de luz (la visibilidad, unas 5 veces la habitación);
   `scene.drift { on: "ladera", wind: [-8, 1], amount: 0.1 }` es el viento que se ve: nieve o arena que corre a ras de suelo;
   `volume.create { look: "steam", at: "taza" }` pone vapor, y también `smoke`, `cloud`, `mist`, `dust`, `groundfog` (niebla baja a jirones, que tapa los pies) o `fire`, que alumbra solo.
   Lo que tiene que comportarse de verdad se simula: `volume.simulate { look: "explosion", at, size: 4, start: 1 }` (`fire`, `smoke`, `steam`, `explosion`, `dust`); con `from: "leño"` arde el objeto entero, rodea lo que haya en medio y tarda unos segundos.
   Para un juego, `render { video: { sheet: { of: "bum", frames: 64 } }, width: 256, file: "bum.png" }`: todos los fotogramas en una imagen transparente, con sus medidas en `tiles`.
   Para retocar una imagen ya hecha sin volver a calcularla, `render { finish: [{ glow: 0.4 }, { contrast: 1.1 }, { vignette: 0.25 }] }`: va sobre la última foto, con `from` sobre un archivo y con `video` en cada fotograma. `help { topic: "finish" }`.
   `opacity` es cuánto tapa. En una habitación con ventana, mejor una caja de `mist` que `scene.fog`. `help { topic: "air" }`.
10. **Una figura para un juego:** esculpe fina, y `io { action: "capture", target: "bota-juego", from: ["bota", "suela", "cordones"],
    faces: 4000, size: 1024 }` saca la malla ligera, la despliega y le pasa el color, el relieve y el brillo a imágenes en
    `proyectos/capturas/`. La respuesta dice qué parte ha encontrado (`found`) y cuánto mide un punto. Con una ligera hecha a
    mano, sin `faces` (necesita UV: `uv.unwrap`); `cut: true` para tela con agujeros o flecos.
    Para que se mueva, `rig.create { bones }`, `rig.bind` y, donde lo automático no acierte, `rig.weights`: una mandíbula
    (`{ target: "cara", bone: "mandibula", points: { where: "z < 1.6 && y < 0" }, soft: 0.03 }`), una manga
    (`{ target, row: ["brazo.l", "antebrazo.l"], blend: 0.08 }`), dientes o botones enteros (`{ target, pieces: true }`).
11. **Para sacarlo fuera:** `io { action: "export", format: "glb" }` hornea las capas y las mete en el archivo
   (UV, imágenes y tangentes), así el modelo llega a Blender o a un motor de juego con su acabado. Cada objeto va con su
   nombre y su eje, colgado de lo mismo que aquí, y las copias comparten malla y textura. `textureSize`
   (256 a 4096) es la imagen de la pieza más grande, o la de cada una: `{ "casa*": 2048, mesa: 4096, resto: 1024 }`; `textures: false` exporta solo el material base. Si algo se mueve, va en una
   animación llamada `escena`, con cámaras; las luces, con `lights: true`.
   **Para un juego**, además, la luz ya hecha: `render { bake: { objects, size: 4096, groups: { ventanas: ["farol*"] } }, file: "luz/casa.exr" }` guarda en las piezas toda la que les llega, un `.exr` por grupo (así se
   enciende y se apaga cada uno), y en el `.json` dónde queda cada pieza: su UV · `scale` + `offset`. Lo que se mueve se deja fuera de `objects`; `detail: { "casa*": 2, hierba: 0.5 }` reparte el detalle. Y
   `render { panorama: true, camera, file: "cielo.exr" }` saca lo que hay alrededor en 360°, para el fondo y los reflejos.
11. **Un vídeo de verdad** (`help { topic: "video" }`): `camera.track { video: "tomas/calle.mp4", height: 1.6 }` saca de él la cámara que lo rodó, con el suelo en z = 0; lo que pongas ahí se queda clavado, y `render { video: true, background: "photo" }` lo rueda encima.
    `render { video: { join: [...], over: [...] } }` monta planos: cámara lenta (`speed: 0.25`), ocho pasos de uno a otro (`way`), sin temblor (`steady: true`), y algo encima o puesto en una pantalla del vídeo (`pin`). Para gafas, `panorama: true` o `180`, con `stereo: true`.
11. **Gente y huellas:** `anim.crowd { target: "ana", count: 30, area: [[-5, -8], [5, 8]] }` saca treinta de un personaje, cada uno a lo suyo y sin chocar; `mesh.tread { target: "nieve", by: ["ana"] }`, después de animar, hunde el suelo a su paso. Un animal trota con `anim.walk { run: true }` y galopa si se le pide velocidad (`speed: 6`).
11. **Al ritmo de la música:** `anim.drive { target: "altavoz", set: { scale: "1 + 0.2 * sound('musica', 'low')" } }`; `beat()` da 1 en cada golpe.
11. **Humo, fuego y nubes de otros programas** entran con `volume.load { file: "humo/humo_0001.vdb" }` (la película entera, si van numerados) y salen con `io { action: "export", format: "vdb" }`. `volume.mesh` saca una malla de cualquiera.
11. **Rehacer una malla sin perder lo que lleva:** `mesh.retopo` hereda UV, pintura, gestos y huesos; para otra que hayas hecho tú, `mesh.transfer { target: "nueva", from: "vieja" }`.
11. **Un archivo de Blender** entra con `object.import { file: "casa.blend", cameras: true, lights: true }`: con sus cuadros, sus materiales, sus modificadores vivos y sus animaciones. Lee los avisos: dicen qué no ha podido entrar y con qué orden queda la luz como allí.
11. **Para montar la imagen fuera:** `scene.layers` reparte la escena en capas con nombre y `render { layers: true, file: "a.exr" }` las guarda todas; `render { passes: "all" }` da además la luz por partes, la distancia y a quién pertenece cada punto. `object.set { catcher: true }` recoge la sombra sobre una foto, `holdout: true` deja un hueco, y
   `render { background: "transparent" }` sale sin fondo, también en vídeo.
12. Un canto vivo no brilla: un `mesh.bevel` pequeño da el reflejo de canto que hace creíble una pieza.
   Ejemplo: [examples/demo-acabado.ts](examples/demo-acabado.ts).

## Si vas a tocar el código

- **Node 24, TypeScript sin compilar** (Node quita los tipos al vuelo). Solo sintaxis borrable: nada de `enum`,
  `namespace` ni propiedades en el constructor. Los imports llevan la extensión `.ts`.
- **Dos dependencias** en el motor, y sin las dos sigue funcionando: `manifold-3d` (WebAssembly), solo para las
  booleanas, y `webgpu` (opcional), para trazar en la tarjeta gráfica; sin ella se traza en la CPU. `three` solo lo
  usa el visor. `KULTURE_GPU=off` obliga a usar la CPU, `KULTURE_THREADS=off`, a hacerlo todo en un hilo (para depurar), y `KULTURE_VIDEO=own`, a codificar los vídeos sin el
  codificador de Windows.
  Kulture cede el paso a los demás programas, también en la tarjeta; `KULTURE_PRIORITY=normal` lo evita: para un rodaje largo con el PC desatendido.
- **Un ejecutable propio**, `native/bin/`: la tarjeta gráfica con sus unidades de trazado de rayos (Rust, en `native/`). Sin él, o con
  `KULTURE_GPU=dawn`, se traza con `webgpu`, unas cinco veces más despacio.
- **Un texto nuevo para la persona va en los dos idiomas**: en el visor se escribe en español con `say("…")` o `` tell`…` `` y su traducción, en `viewer/js/en.js`
  (también el `label` de cada operación).
- Tests: `npm test` (deben pasar todos). Demostraciones: `npm start` y, en otra consola, `npm run demo`
  (guerrero), `npm run demo:criatura` (orgánico), `npm run demo:soporte` (duro: booleanas y biseles),
  `npm run demo:acabado` (texturas, luces y render del soporte), `npm run demo:esqueleto` (esqueleto y animación) o
  `npm run demo:radio` (tres agentes, de la primera pieza al render).
- Estructura y decisiones: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

Reglas del proyecto:

1. **Todo lo nuevo nace como operación** (`defineOp` en `src/ops/`), con parámetros declarados, `summary`, `label`
   en español para el visor y al menos un `examples`. Nada de funciones que solo se puedan llamar desde código.
   Los tipos de parámetros están en `src/core/schema.ts` (`S.id`, `S.vec3`, `S.mat`, `S.words`…): con ellos salen
   solos la validación, la ayuda, el «¿quisiste decir…?» y la forma de llamarla desde un guion (primero el parámetro
   principal, después los demás obligatorios en orden y el resto en un objeto). Si una IA pediría la operación con otro
   nombre, añádelo a `HABITS` (`src/core/ops.ts`).
   Dos piezas a ras (una pata y su larguero) se ven a rayas: hunde una un par de milímetros. `look` lo dice, y una prueba lo mira en todos.
   Un componente ya hecho nuevo es un guion en `src/parts/` y nada más: el frente hacia −Y, apoyado en z = 0, con sus límites en los comentarios
   del principio. Si crea una malla a partir de unas medidas, lleva `shapes` (qué punto suyo va donde se pide): así se rehace con `mesh.remake`. Un
   modificador nuevo es su tipo y cómo se aplica, en `src/core/modifiers.ts`, y cómo se pide, en `KINDS` (`src/ops/modifier.ts`). Quien
   corte caras de algo que puede ser redondo pasa el resultado por `softened` (`src/mesh/soft.ts`).
2. **Las mallas son inmutables.** Una herramienta recibe una `PolyMesh` y devuelve otra. Nunca se edita en sitio. **Y si nada
   cambia, devuelve la misma:** que dos copias usen el mismo objeto es lo que las hace gratis en el render, las vistas, el
   archivo y el visor (`src/core/share.ts` vuelve a juntar las que salgan iguales al acabar cada lote).
3. **Las caras nuevas llevan región** con nombre, para que la siguiente operación pueda referirse a ellas.
4. **Los errores enseñan:** `KultureError` con `hint` (qué hay disponible, qué se quiso decir) y `example`.
5. **Respuestas cortas y en números** (redondeo a milímetros con `rv`/`r3`). Nada de volcar la malla, ni una línea por copia:
   las listas de objetos pasan por `families` y `idRanges` (`src/core/families.ts`). `test/muchas.test.ts` lo vigila.
6. **Cada operación marca su foco** (`tx.focus`): es donde el visor pone el cursor del agente. Y no se calla nada: si un
   parámetro no sirve en ese caso, es un error (`run` recibe en `given` lo que se escribió de verdad).
7. **Una herramienta de malla nueva trae su test** (`test/mesh.test.ts`, `test/organico.test.ts`,
   `test/duro.test.ts`, `test/formas.test.ts`): malla cerrada y volumen esperado. Comprueba que la prueba **falla sin
   tu cambio**: una que pasa siempre no vigila nada.
8. El visor (`viewer/js/`, módulos sueltos sin compilar) es **solo lectura**. Si algo hace falta para mirar mejor, va al
   visor; si cambia el modelo, es una operación. Lo que cambie lo que se ve llama a `stir()` (rehace las sombras) y lo que
   solo mueve la cámara, a `wake()`. `test/visor.test.ts` comprueba que los elementos, iconos y funciones que se usan existen.
9. **Lo que corre por rayo, píxel, texel o punto** (`src/render/`, `src/tex/eval.ts`, `noise.ts`, `edgefield.ts`, `bake.ts`) usa
   solo números y arrays tipados, escribe en un `out` que recibe y no reserva memoria. Esos archivos viajan a los
   hilos de trabajo: no importan nada de `core/doc`, `ops` ni `mesh`. Contratos: `src/tex/types.ts` y
   `src/render/types.ts`.
10. **El trazador se prueba con números exactos** (`test/render.test.ts`): horno blanco, irradiancia de cada tipo
    de luz, misma imagen con cualquier número de hilos. Si tocas el material o las luces, esos tests mandan. **Hay dos
    trazadores con las mismas fórmulas**, el de JavaScript (`src/render/`, `src/tex/eval.ts`) y el de la tarjeta
    (`src/gpu/wgsl/`): un cambio va en los dos, y `test/gpu.test.ts` los compara.
    **Un vídeo no se limpia como una foto** (`src/gpu/temporal.ts`): cada fotograma toma prestadas las muestras de los de alrededor. Lo que
    añadas a la película y se vea en un vídeo pasa también por `note` y `join` (`wgsl/temporal.wgsl`), y el revelado está en dos sitios,
    `src/render/post.ts` y `wgsl/develop.wgsl`; `test/temporal.test.ts` los compara.
11. **Esqueletos:** la pose vive en el esqueleto (`rig.pose`) y llega a sus mallas como matrices en `skin.mats`;
    eso lo hace solo el repaso de `src/rig/bind.ts` que corre tras cada operación. Las operaciones nunca escriben
    `skin.mats` a mano. Lo que hornea una matriz dentro de una malla vinculada corrige `skin.bind` (`rebaseSkin`).
    Texturas, atlas y booleanas parten de `restMesh` (la forma en reposo); lo que se ve, de `evaluatedMesh` o
    `shownTriangles`. Los tests de esqueletos están en `test/esqueleto.test.ts`.
12. **Una receta de material se resuelve en un solo sitio:** `src/tex/ir.ts` la convierte en números, y de ahí salen
    los dos evaluadores. Los valores por defecto y los tamaños `"auto"` viven ahí y en ningún otro lado.
13. **Los guiones no ejecutan JavaScript de verdad:** los lee `src/script/` con su propio intérprete, sin acceso al
    disco ni a la red. Lo que se añada al lenguaje va en `std.ts`, y sale en `help { topic: "script" }`.
14. **Solo `src/io/library.ts` sale a la red,** y solo si alguien lo pide: direcciones fijas, tamaño y huella
    comprobados, y la carpeta aparece entera o no aparece. Las imágenes las lee `src/io/image.ts`, que no se fía de nada.
15. **El servidor habla con `Desk`, no con `Kulture`** (`src/side/`). Lo que tarde y sea nuevo va en `CHORES`. En el documento solo valen datos
    sueltos, `Map`, `PolyMesh` y listas (también tipadas): nada de funciones, fechas ni clases, que no cruzan a otro hilo. Un estado no se
    modifica nunca, ni por dentro. Los números de identidad y de versión salen de `src/core/ident.ts`. `test/hilos.test.ts` lo vigila.
