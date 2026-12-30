# Arquitectura de Kulture

## La idea

Los programas de modelado están hechos para manos y ojos: ratón, atajos, mirar la pantalla. Una IA los usa
«desde fuera» y mal. Kulture le da la vuelta: **el modelo es un documento de datos, cada cambio es una operación
con parámetros declarados, y el resultado vuelve en números y en imágenes hechas para ser leídas**.

Lo que una IA necesita y cómo lo resuelve Kulture:

| Necesidad | Solución |
|---|---|
| No depender de clics ni coordenadas de pantalla | Operaciones con nombre y parámetros (`mesh.extrude { target, faces, distance }`) |
| Referirse a partes del modelo de forma estable | Ids legibles por objeto y **regiones con nombre** por cara, en vez de índices |
| No calcular coordenadas a ojo | Colocación por relación (`on`, `anchor`, `object.align`) y selección por descripción (`"+z"`, `{where}`) |
| Equivocarse sin romper nada | Lotes atómicos, prueba en seco, historial con deshacer y puntos de control |
| Corregirse sola | Errores con pista, «¿quisiste decir?» y ejemplo correcto |
| Saber cómo quedó sin gastar contexto | Respuestas cortas: tamaño, centro y nº de caras de lo que cambió |
| Ver el resultado | Renderizador propio: vistas ortográficas con escala, rótulos, colores por región, magenta en caras del revés |
| No cargar con 300 herramientas | Ocho acciones; el catálogo se pide con `help` cuando hace falta |
| Decir mucho con poco texto | Un guion con variables, bucles y funciones que llama a las mismas operaciones |
| Trabajar varias a la vez | Un solo motor con el documento; cada agente con su nombre y su color |

## Piezas

```
agentes ──MCP (stdio)──┐
agentes ──HTTP JSON────┼──> servidor local (127.0.0.1:7717) ──> Desk ──> Kulture (motor) ──> Document
consola ──cli.ts───────┘            │                             └──> ayudantes: otros hilos, cada uno con su Kulture
                                    └──SSE /events──> visor (navegador, solo lectura)
```

- **`src/math/vec.ts`**: vectores y matrices. Z arriba, matrices por columnas.
- **`src/mesh/`**: el núcleo de malla.
  - `mesh.ts`: `PolyMesh` (caras de cualquier nº de lados en formato compacto, región y ranura de material por
    cara), `MeshBuilder`, triangulación (recorte de orejas para n-gons) y normales con ángulo de suavizado.
  - `primitives.ts`: caja, plano, cilindro/cono, esferas (uv, quad, ico), toro, cápsula, torno y tubo.
  - `edit.ts`: extruir, insertar, subdividir (Catmull-Clark), cortar por plano, espejo, grosor, soldar, tapar
    huecos, suavizar y deformar (taper, twist, bend, inflate, noise, spherify, formula).
  - `select.ts`: el lenguaje de selección de caras y el de aristas.
  - `where.ts`: el intérprete de las expresiones `where` (gramática propia; no ejecuta JavaScript).
  - `bevel.ts`: bisel de aristas (chaflán y redondeado, con casquete esférico en las esquinas).
  - `boolean.ts`: unión, diferencia e intersección de sólidos (el cálculo exacto lo hace Manifold).
  - `bridge.ts`: unir dos contornos (cuello, asa, agujero pasante, tira entre bordes) y `loopcut.ts`: cortar en anillo.
  - `cleanup.ts`: fundir caras coplanares en polígonos y quitar vértices sobrantes. `planar.ts`: ver si un polígono se
    cruza y volver a partir los que lo hacen (lo usa el bisel junto a los agujeros).
  - `shatter.ts`: romper un sólido en trozos que casan.
  - `unwrap.ts`: desplegar una malla en trozos planos; `corners.ts`: cortar o redondear esquinas.
  - `nail.ts`: una uña que nace de un dedo.
  - `sculpt.ts`: trazos de escultura por datos (un camino, un radio y una fuerza) y «agarrar».
  - `outline.ts` y `font.ts`: siluetas planas con agujeros (figuras, puntos, trazados SVG, texto con las letras del
    sistema); `shapes.ts` las convierte en piezas: con grosor, barridas por un camino o unidas en una piel.
  - `curve.ts`: un camino (recto, con las esquinas en arco o suave) recorrido por longitud, con un marco que no se retuerce. `along.ts`: repetir
    una malla por él o doblarla con él, y cortarla en rebanadas; `chains.ts`: aristas sueltas encadenadas en líneas.
  - `imprint.ts`: marcar un dibujo en una superficie. `soft.ts`: que lo redondo se siga viendo redondo alrededor de un corte.
  - `lattice.ts` (una jaula que deforma), `wire.ts` (una barra por arista) y `wrap.ts` (pegar a otra superficie).
  - `extremes.ts`: qué vértice llega más lejos en una dirección, sin mirarlos todos (cajas y encuadres de miles de copias).
  - `ground.ts`: un suelo con detalle de cerca desde un mapa de alturas (sus cuentas van en el corro).
  - `refine.ts` y `displace.ts`: partir la malla en triángulos parejos y empujarla según una máscara de material.
  - `terrain.ts` y `crag.ts`: el terreno. `crag.ts` dice dónde cae cada punto y cuánta nieve se le queda (cuentas puras, para el corro) y `terrain.ts`, dónde hacen falta puntos.
  - `scatter.ts`: puntos repartidos sobre una superficie sin que se monten, copias apoyadas en ella y fibras.
- **`src/cloth/`**: la tela. `solver.ts` la simula (dinámica por posiciones con el patrón plano de cada pieza: así
  sabe cuánto se estira cada hilo) y al final la alisa; `collider.ts` es con lo que choca; `body.ts`, el cuerpo de lo que va relleno, y `free.ts` lo saca de donde nazca metido.
- **`src/physics/`**: las cosas que caen. `shape.ts` prepara la forma de cada objeto para chocar (triángulos en un árbol,
  puntos de apoyo repartidos por trozos, aristas que se pueden cruzar, peso y centro); `world.ts` las deja caer, busca los
  contactos y los resuelve; `mouth.ts` encuentra la boca de un recipiente llenándolo de agua desde arriba.
- **`src/script/`**: los guiones. `parse.ts` lee un JavaScript recortado, `run.ts` lo ejecuta con su propio
  intérprete, `std.ts` son las funciones que ofrece (vectores, puntos, azar) y `host.ts` convierte cada operación
  del registro en una función y revisa el guion entero antes de empezar. `variants.ts` prueba varias versiones sin tocar la escena; `recipe.ts` saca
  los parámetros de un guion y `library.ts` lee los componentes ya hechos, que están en **`src/parts/`**.
- **`src/clay/`**: la arcilla. `sdf.ts` define las piezas como funciones de distancia y cómo se funden;
  `mesher.ts` las convierte en malla de quads («surface nets») evaluando solo los bloques cercanos a la
  superficie (y siguiéndola si se sale de ellos), y pone a cada cara la región de la pieza que la forma.
- **`src/core/`**: `doc.ts` (documento, objetos inmutables, historial, modificadores; `restMesh` es la malla en
  reposo, `evaluatedMesh` la que se ve con la pose y `shownTriangles` sus triángulos en el orden del reposo),
  `ops.ts` (registro de operaciones, transacción `Tx`, ejecución por lotes con eventos), `modifiers.ts` (la pila de
  modificadores, sin conocer el documento), `live.ts` (lo que depende de otro objeto lo sigue), `component.ts` (los
  grupos hechos por un guion con parámetros), `motion.ts` (lo que hace un objeto o un material en el tiempo, como datos y cuentas puras) y `time.ts`
  (la escena entera en un segundo), `film.ts` (toda ella fotograma a fotograma, para el visor), `morph.ts` (formas clave: mezclarlas, llevarlas de una malla a otra y atarlas a un hueso), `tree.ts` (colgar y
  descolgar sin que nada se mueva), `schema.ts` (validación y normalización de parámetros, y cómo se llaman en otros
  programas), `families.ts` (juntar las copias en las respuestas, rangos y comodines), `share.ts` (que lo igual sea lo
  mismo), `common.ts` (que lo que cuesta se calcule una vez para todos los hilos), `tight.ts` (con qué se hizo cada malla, apretado), `team.ts` (reservas y deshacer por agente), `errors.ts`.
- **`src/ops/`**: las operaciones, por familia: `create`, `object`, `meshedit`, `hard` (bisel, booleana,
  limpieza), `clay`, `sculpt`, `modifier`, `material`, `scene`, `rig` (esqueletos y sus animaciones), `motion` (la línea de tiempo:
  de un segundo a otro, por un camino, cogido de alguien), `acting` (andar), `hands` (tocar y mirar), `carry` (coger y llevar), `surface` (relieve,
  reparto y fibras), `morph` (gestos), `topology` (reducir, rehacer, unir contornos y cortar en anillo), `cloth`, `decal`, `import` y
  `physics` (caer y apilar).
- **`src/rig/`**: los esqueletos. `rig.ts` son las cuentas puras (cuaterniones, evaluar una pose, matrices de
  piel, apuntar, girar en ejes del mundo, cinemática inversa, mezclar poses y muestrear animaciones, deformar);
  `limits.ts`, hasta dónde gira cada hueso y la postura natural de brazos y piernas;
  `play.ts`, la pose de una animación en un instante con los pies clavados: la usan el visor, el GLB, `look` y `anim.goto`,
  y nadie más llama a `sampleClip`; `blend.ts` funde varias; `act.ts` es un personaje en un segundo de la escena, con los pies quietos en el suelo
  aunque el camino tuerza; `tasks.ts`, lo que hacen unos huesos encima (llegar, mirar, apuntar) y cómo ayuda el cuerpo; `gait.ts` hace pasos a la medida
  de un cuerpo, `stride.ts` los reparte por un camino y `route.ts` busca por dónde se puede pasar; `plant.ts`, qué huesos son pies, cómo es su suela, cuándo pisan y cuánto resbalan;
  `weights.ts` deduce los pesos; `skinning.ts` dobla la malla y `slopes.ts` dice cómo cambian los pesos alrededor de cada vértice, que es lo que decide hacia dónde mira; `bind.ts` calcula el vínculo de una malla y el repaso que corre tras cada
  operación; `templates.ts` ajusta las plantillas (bípedo, cuadrúpedo, cadena) a una malla.
- **`src/query/ask.ts`**: consultas (escena, objeto, medir, selección, salud, contactos). `critique.ts`: la crítica de una imagen. `motion.ts`: lo que
  pasa a lo largo del tiempo y lo que va mal, con su segundo. `rig.ts`: esqueletos
  y calidad del vínculo (con la prueba de doblar cada articulación).
  `contact.ts`: distancia entre superficies (triángulos en el mundo, árbol de cajas por objeto y recorrido de los
  dos árboles a la vez) y volumen compartido entre sólidos (con Manifold).
- **`src/look/`**: el renderizador por software (`raster.ts` busca qué se ve en cada punto, `coat.ts` le da color y `render.ts` monta la vista), PNG y texto (`png.ts`, comprimido en `press.ts`), y la letra generada
  (`font-data.ts`, con `tools/make-font.py`).
- **`src/core/eye.ts`**: la cámara como la ven todos (render, `look`, la foto): dónde cae un punto en la imagen y al revés.
- **`src/ref/`**: comparar con una foto. `reference.ts` la lee una vez y guarda lo aprendido; `picture.ts` la pasa a luz lineal y
  Oklab; `cut.ts` separa el objeto del fondo, con `flow.ts` (corte mínimo) y `edges.ts` (cantos y distancias); `outline.ts` saca
  su contorno más fino que un píxel; `pose.ts` busca la cámara; `compare.ts` mide las diferencias y `report.ts` las convierte
  en zonas y arreglos; `ruler.ts` es la regla y el cuentagotas; `sheet.ts`, las láminas; `trace.ts` da el contorno
  en metros para dibujar con él.
- **`src/tex/`**: las texturas. `types.ts` es el contrato (gramática de capas y máscaras, evaluador);
  `grammar.ts` valida lo que escribe la IA; `ir.ts` resuelve la receta a números (es lo único que sabe qué significa
  cada campo y cada valor por defecto); `noise.ts` y `edgefield.ts` son los campos (ruido, celdas, cantos y
  huecos sacados de la geometría); `eval.ts` la compila a funciones y `src/gpu/encode.ts`, a instrucciones para la
  tarjeta; `prepare.ts` lo conecta con la
  malla (máscaras por región, tamaños automáticos, resumen en números); `presets.ts`, los materiales hechos.
  Para el visor: `atlas.ts` despliega las UV solo, `bake.ts` lleva las capas a imágenes y `baker.ts` lo hace
  en hilos aparte y guarda el resultado.
- **`src/render/`**: la imagen final. `bvh.ts` (qué toca un rayo; un árbol por malla, guardado, y otro encima con las
  copias), `bsdf.ts` (cómo rebota la luz en un material), `thinfilm.ts` (láminas finas y vidrio que separa los colores), `lights.ts`, `env.ts`, `sky.ts`, `cirrus.ts`, `aerial.ts` y `hdr.ts` (luces,
  entorno, cielo físico, sus nubes altas, el aire hasta lo lejos y fotos HDR), `sampler.ts`, `integrator.ts` (el trazador de caminos), `aim.ts` (a dónde apuntar desde cada punto), `glow.ts` (lo que brilla sin ser una luz), `face.ts` (de un impacto a su cara), `thin.ts` (lo fina que es una pieza translúcida), `scene.ts` (del
  documento a datos planos), `render.ts` (trabajos), `cpu.ts` + `worker.ts` (el motor por hilos), `post.ts`
  (exposición y filtro de ruido sencillo), `tone.ts` (AgX y demás curvas, resplandor, retoques), `shutter.ts` y `motion.ts` (qué se mueve con el obturador abierto, y su recorrido) y `stage.ts` (lo que un fotograma de un vídeo deja hecho para el siguiente). `ready.ts` tiene listas las
  mallas antes de la primera vez, en los hilos de la cuadrilla (`workshop.ts` es lo que hace cada uno; `means.ts`, lo que vale de media cada material). `types.ts` es el
  contrato entre todas.
- **`src/lab/`**: el laboratorio de imagen. `steps.ts`, qué se puede pedir; `lab.ts`, quien lo hace, en orden; `open.ts`, de dónde sale la imagen y cómo se guarda; `reel.ts`, lo mismo en un vídeo; lo demás, cada familia de pasos (color, desenfoques, brillos, croma, máscaras, pintura).
- **`src/gas/`**, **`src/gpu/gas.ts`** y **`gas.wgsl`**: humo, fuego y explosiones simulados. `looks.ts`, los aspectos ya afinados; `solids.ts`, las mallas vistas por el aire; `simulate.ts` y su hilo, el cálculo; `film.ts`, lo que queda guardado; `glow.ts`, su luz, y `small.ts`, la copia pequeña del visor.
- **`src/volume/`** y **`src/render/haze.ts`**: lo que flota en el aire. `recipe.ts` convierte una receta corta (forma, tamaño, cuánto tapa) en una
  rejilla de densidad, `body.ts` saca la forma de una malla cerrada y `pack.ts` lo pasa todo al trazador, con las luces del fuego. `haze.ts`, y su copia
  `wgsl/haze.wgsl`, son las cuentas: cuánto deja pasar un tramo, dónde choca un rayo y en qué punto conviene mirar la luz. `src/look/air.ts`
  lo dibuja en `look` y `viewer/js/air.js` en el visor.
- **`src/draw/`**: la escena dibujada, como un anime. `pens.ts` (lo que dice cada material y la escena), `draw.ts` (lo sube y da las pasadas de `gpu/wgsl/draw.wgsl`) y
  `sketch.ts` (el sol, el fondo y el resplandor). El acabado: `finish.ts` (qué se puede pedir y cómo se entiende) y `lab.ts` (las pasadas de `gpu/wgsl/finish.wgsl`). `read.ts` lee
  los ajustes de todos ellos con una tabla de reglas, que es también su ayuda. Pintada en vez de entintada (`drawn: { paint }`): `paint.ts` (la luz, el aire y los números que se
  suben), `sky.ts` (el cielo y sus nubes), `easel.ts` (lo que va a la tarjeta: la lámina del cielo, que hace `wgsl/sky.wgsl`, y los números de la luz), `sway.ts` (el viento, que inclina cada copia al ir a dibujarla), `hold.ts` (la geometría, en las unidades de rayos) y `wgsl/painted.wgsl`, que pone los
  mismos puntos que `draw.wgsl`: las pasadas de después (bordes, tinta, acabado) no se enteran.
- **`src/gpu/`**: el mismo trazador en la tarjeta, con WebGPU. `device.ts` la busca y la abre, `encode.ts` pasa la
  escena y las recetas a memoria de la tarjeta, `tracer.ts` reparte el trabajo en trozos cortos, `denoise.ts` es el
  filtro neuronal (la red de Open Image Denoise con sus pesos, en `weights/`; sus capas, en `net.ts`) y `backend.ts` elige entre la tarjeta y
  la CPU. En un vídeo, `temporal.ts` limpia cada fotograma con los de alrededor y `develop.ts` lo revela sin sacarlo de la tarjeta. Los sombreadores están en `wgsl/`. Donde hay una tarjeta que traza rayos por su cuenta, `remote.ts` habla con un proceso aparte (`native/`) que
  la maneja; `waves.ts` lleva los caminos por oleadas y `rays.ts` (con `shelf.ts`) tiene allí la geometría.
- **`native/`**: ese proceso, en Rust (wgpu sobre Vulkan). `bin/<sistema>-<procesador>/` lleva el ejecutable ya hecho; se rehace con
  `cargo build --release` y se copia ahí. Las órdenes que entiende están en `src/orders.rs`: si cambia una, cambia `src/gpu/remote.ts`.
- **`src/light/`**: los dibujos que se ponen delante de una luz y las bombillas de catálogo.
- **`src/motes/`**: lo que vuela a miles. `looks.ts`, cómo es cada cosa (chispas, lluvia, hojas); `grains.ts`, la forma de una; `motes.ts`, sus vuelos, los huecos y la malla de cada instante, y sus números para un motor de juegos. Las echa a volar `ops/particles.ts`.
- **`src/fluid/`**: líquidos que caen. `solver.ts` los mueve, `skin.ts` les hace la superficie y `skins.ts` la reparte entre hilos (`skin-worker.ts`). La película va en `src/core/flow.ts`. El que revienta en el aire no se simula: `splash.ts` dice de qué láminas se hace
  cada caso, `weave.ts` lo que hace una lámina en cada instante y `cells.ts` por dónde se rasga.
- **`src/soft/`**: lo que cambia de forma. `solver.ts` hace caer cosas blandas y `film.ts` deja una película de la forma en pocas formas clave (también las telas de `src/cloth/`).
- **`src/sound/`**: lo que suena. `matter.ts` sabe cómo resuena una cosa por lo que es, `touch.ts` lo que le pasa (golpe, roce, montón, rotura, aire, explosión, energía), `design.ts` monta un sonido por capas, `recipes.ts` trae unos cuantos ya montados, `basics.ts` son los golpes y pasos de siempre y `ear.ts` dice lo que se oye (`drawn.ts` lo dibuja); `make.ts` hace los ruidos sencillos y los que duran, `files.ts` y `wav.ts` leen archivos, `events.ts` saca los pasos y los golpes de la animación, `align.ts` casa una voz
  con su texto, `mix.ts` mezcla y mide, `track.ts` hace la banda sonora de un trozo de escena y `aac.ts` la comprime; `rehearse.ts` reparte todo eso en hilos (`studio.ts`). Lo que se guarda, en `src/core/sound.ts`.
- **`src/video/`**: los vídeos. `shot.ts` decide el plano (segundos, vuelta, encuadre, cortes), `shoot.ts` lo rueda, `strip.ts` dice en qué orden se trazan y se juntan los fotogramas, `titles.ts` escribe encima, `gif.ts` lo guarda en GIF, `kept.ts` guarda lo hecho,
  `watch.ts` lo cuenta en números y saca la hoja, y `answer.ts` es lo que se contesta. Lo demás es el codificador: `tape.ts` reparte los fotogramas en hilos
  (`worker.ts`) y monta el archivo (`mp4.ts`); `encoder.ts` es un fotograma por dentro. Los vídeos grandes los codifica el de Windows (`windows.ts` y `windows.cs`; sus paquetes los lee `packets.ts`).
  `montage.ts` junta planos ya rodados, con cada fotograma hecho en un hilo (`frame.ts`).
- **`src/core/scene.ts`**: luces, cámaras, ajustes de escena y la tabla de unidades de luz.
- **`src/io/fbx.ts`** (los nodos), **`fbx-in.ts`** y **`fbx-out.ts`** (lo que significan), **`usd.ts`** (USDZ) y **`prints.ts`** (3MF y PLY); `gltf-read.ts` lee el glTF del que parten los que salen.
- **`src/io/files.ts`**: guardar/abrir proyectos y exportar OBJ y STL. **`binary.ts`** es cómo van los grandes. **`glb.ts`** escribe el GLB entero (piezas, texturas, esqueletos, cámaras,
  luces) y **`glb-time.ts`**, lo que se mueve: mira la escena muchas veces por segundo y se queda con las claves que hacen falta.
- **`src/io/model.ts`** lee modelos de otros programas; **`gltf-rig.ts`**, sus esqueletos y animaciones. Meterlos en la escena es de `ops/import.ts`.
- **`src/engine.ts`**: la clase `Kulture` con las ocho acciones, en un solo hilo y al momento. Todo lo demás son puertas.
- **`src/side/`**: el motor en varios hilos. `desk.ts` es el mostrador por el que habla el servidor: da turnos a lo que cambia el
  documento y reparte lo que tarda; `helpers.ts` lleva los ayudantes (y el del render) y `worker.ts` es cada uno por dentro; `chores.ts`, lo que
  se les puede encargar; `link.ts` es la conversación con uno y `mirror.ts`, el documento a los dos lados mandando solo lo nuevo. `crew.ts` es la cuadrilla: hilos sin motor ni documento
  (`hand.ts`) para trabajos sueltos que reciben listas y devuelven listas; el que los pide no espera parado.
- **`src/core/compiled.ts`**: los módulos ya compilados, en `.kulture/compilado/` (decisión 273).
- **`src/core/threads.ts`**: arrancar un hilo (`hire`), que atienda (`attend`) y soltarlo (`dismiss`): no hay otra manera (decisión 271). **`src/core/zip.ts`** es la
  única puerta a `zlib`. Todos nacen en `cradle.ts`. Los del corro (`side/pool.ts`) se van solos y nadie los suelta.
- **`src/core/ident.ts`**: números que valen en todos los hilos: el de cada cosa (`gid`) y el de cada versión (`nextRev`).
- **`src/server/http.ts`**, **`src/mcp/server.ts`**, **`src/cli.ts`**, **`src/client.ts`**: las puertas.
- **`src/server/shelf.ts`**: la estantería, lo guardado en `proyectos/` para que el visor lo enseñe. Las miniaturas y las
  portadas las hace `thumb-worker.ts` en su hilo y quedan en `.kulture/miniaturas/`.
- **`viewer/`**: el visor (three.js), en módulos pequeños que se hablan con avisos (`bus`, en `dom.js`). `session.js` escucha
  `/events` y decide qué se ve (el directo, un paso anterior o un proyecto guardado); `model.js` pide mallas y texturas;
  `flocks.js` dibuja juntas las copias; `stage.js` es el lienzo, las luces, el suelo y la cámara; `marks.js`, lo que se dibuja encima (cursores, contornos,
  medidas); `motion.js`, los mandos de lo que se mueve; `film.js` reproduce la escena entera y `skinned.js` dobla una malla en la tarjeta; `identity.js`, las figuras de las IAs; `panels.js`, `gallery.js`, `timeline.js` y
  `projects.js`, los paneles; `main.js` los une y lleva el teclado. Las letras van dentro: no pide nada a internet.

## Decisiones

1. **Mallas inmutables.** Cada herramienta devuelve una malla nueva. Deshacer es guardar una referencia, el
   visor cachea la geometría por versión (`meshRev`) y se puede repasar cualquier paso del historial sin recalcular.
2. **Un motor, muchas puertas.** MCP y la consola son puentes finos hacia el servidor local: así todos los
   agentes comparten documento y el visor lo ve todo.
3. **Eventos por operación, también dentro de un lote.** El visor ve cada operación aunque el lote aún no se haya
   confirmado; si falla, llega un `sync` y vuelve al estado real.
4. **El visor reproduce a ritmo humano.** Un lote de 30 operaciones tarda milisegundos; el visor las encola y las
   enseña con una pausa que se acorta si hay cola.
5. **Renderizador propio para la IA, WebGL para la persona.** El primero no necesita GPU ni navegador, es
   determinista y añade lo que un modelo necesita para leer (escala, rótulos, colores por región). El segundo
   solo tiene que verse bien.
6. **TypeScript sin compilar y casi sin dependencias.** Menos piezas que se rompan, arranque instantáneo y
   cualquier agente puede leer el código tal cual se ejecuta. Las excepciones son `webgpu` (opcional: sin él se traza
   en la CPU) y `manifold-3d` para las booleanas: es el único cálculo donde «casi siempre bien» no vale (una booleana que deja un hueco estropea
   todo lo que venga después) y esa librería garantiza un sólido cerrado.
7. **Lo orgánico se modela con arcilla, no empujando vértices.** A una IA le cuesta mover cientos de vértices
   con sentido, pero describe muy bien «un elipsoide aquí, una cápsula de aquí a allí». La arcilla se regenera
   entera en décimas de segundo, así que corregir proporciones es cambiar un número. Solo al final se hornea a
   malla y se añade el detalle con trazos.
8. **Los trazos de escultura son predecibles.** El camino se pega a la superficie y se reparte a distancias
   iguales, y `strength` es un tope de altura: la IA sabe cuánto va a moverse la superficie antes de pedirlo.
9. **Las booleanas devuelven polígonos, no triángulos.** Cada triángulo del resultado recuerda de qué cara salió:
   se vuelve a fundir con sus hermanos, conserva región y material, y las caras de la herramienta reciben un
   nombre propio. Una cara que quedaría con un agujero se parte en dos polígonos simples.
10. **El bisel trabaja por sectores, no por caras.** Las caras coplanares que rodean un vértice (las que deja una
    booleana o una triangulación) cuentan como una sola esquina, así que el resultado no depende de cómo esté
    partida una superficie plana. Cada esquina recibe su punto, cada arista su franja y cada vértice su tapa: la
    malla sale cerrada por construcción.
11. **La anchura del bisel es local.** Si no cabe junto a una arista corta o una cara estrecha, se estrecha solo
    ahí y se afina poco a poco hacia los vecinos, en vez de recortar toda la pieza o cruzar caras.
12. **Textos en español** (errores, ayuda, etiquetas) porque el dueño del proyecto lee el visor; los nombres de
   las operaciones van en inglés con los términos de Blender, que es lo que los modelos conocen.
13. **El motor solo obedece a quien debe.** Escuchar en 127.0.0.1 no basta: cualquier web abierta en el navegador
    puede mandar peticiones a localhost. El servidor exige `Host` local, rechaza cualquier `Origin` que no sea el
    propio visor y solo acepta POST en JSON (un navegador no puede mandar eso desde otra web sin permiso CORS, y no
    se lo damos a nadie). Los agentes no mandan `Origin`, así que no les afecta.
14. **Las expresiones `where` no son JavaScript.** Las lee un intérprete con su propia gramática y una lista
    cerrada de nombres, propiedades y funciones: no hay forma de llegar a nada más. Un filtro de palabras delante
    de `new Function` se podía burlar con una comilla escapada.
15. **Los archivos no salen de `proyectos/`** y **cambiar de documento no tira trabajo**: `io new` y `io open` se
    niegan si hay cambios sin guardar (con `force` guardan antes una copia en `proyectos/autoguardado/`).
16. **Los contactos se miden en las superficies.** Las cajas envolventes solo sirven de filtro rápido: la respuesta
    sale de la distancia real entre triángulos y, si dos sólidos se cruzan, del volumen que comparten. Una IA
    necesita «te sobran 9 mm por debajo» o «flota a 2,1 cm de la mesa», no «las cajas se solapan».
17. **Las texturas son recetas evaluadas en 3D, no imágenes.** Una IA no pinta píxeles ni coloca islas UV:
    describe capas («óxido en los huecos», «desgaste en los cantos», «manchas que cubren el 30 %»). Cada capa es
    un cambio de propiedades con una máscara, y todo se evalúa en el espacio del objeto, en metros: sin costuras
    y sin UV. `coverage` ecualiza cualquier campo para que «30 %» signifique 30 % de superficie.
18. **Cantos y huecos salen de la geometría.** Para cada punto se suma el ángulo de las aristas cercanas por la
    longitud que cae dentro de un radio, con forma cerrada: no depende de cómo esté partida la malla, y un
    cilindro de pocos lados no sale rayado.
19. **Dos ojos distintos.** `look` es la vista rápida de diagnóstico (rótulos, escala, magenta en caras del
    revés). `render` es la imagen final: trazador de caminos propio, en la tarjeta gráfica o en hilos, con
    presupuesto de tiempo y el resultado descrito en números (exposición, ruido, encuadre) para que la IA lo juzgue.
20. **El material conserva la energía.** Difuso + GGX sumados sin más dan un blanco que devuelve más luz de la
    que recibe y metales rugosos que se oscurecen; aquí el lóbulo especular se compensa con una tabla y el
    difuso recibe solo lo que sobra. Lo comprueba el test del horno blanco.
21. **Las luces se piden por nivel.** Los vatios no se aciertan a ciegas (la luz cae con el cuadrado de la
    distancia); `level: 1` = «bien iluminado en el punto al que apunta» y el motor calcula la potencia. Las
    unidades coinciden con las de Blender y three.js (tabla en `src/core/scene.ts`).
22. **Exposición automática midiendo la luz, no el sujeto,** para que un objeto negro siga negro. La curva por
    defecto es AgX, la de Blender (las luces fuertes se apagan con naturalidad); `neutral` respeta el color pedido.
23. **Lo que hornea una matriz en la malla arrastra su textura.** `object.apply`, duplicar en espejo y
    emparentar actualizan `texFrame`, así que vetas y manchas no saltan de sitio.
24. **El visor recibe las texturas horneadas, y la IA no se entera.** Nadie pide «hornear»: cuando un objeto
    tiene capas, el motor despliega sus UV, hornea en hilos aparte y el visor pasa del color medio a la imagen
    pequeña y de ahí a la completa. Cada pieza recibe la resolución que le toca por su tamaño en la escena. El
    mapa de normales se escribe en el marco que three.js calcula por derivadas, para no mandar tangentes.
25. **Las versiones no se repiten entre arranques.** El navegador cachea geometría y texturas por versión; los
    contadores arrancan en la hora del reloj para que, tras reiniciar el motor, no enseñe lo de antes.
26. **Exportar con texturas es lo mismo que enseñarlas.** El GLB reutiliza el atlas y el horneado del visor; solo
    cambia el marco del mapa de normales, que aquí es el de glTF (tangente del archivo, bitangente = normal ×
    tangente). Las imágenes van incrustadas y dos copias de una pieza las comparten. Como hornear tarda, exportar
    con texturas devuelve una promesa y trabaja sobre el estado del momento en que se pidió.

27. **Los huesos se posan con intenciones del mundo, no con ángulos locales.** Una IA no sabe qué es «girar 30° el
    eje X local de un hueso cuyo marco depende de su padre», pero sí «que el brazo apunte al frente» o «que la mano
    llegue a este punto con el codo hacia fuera». `aim`, `aimAt`, `rotate` (ejes del mundo), `reach` con `pole` y
    `move` se traducen a giros locales dentro del motor. Con dos huesos, la cinemática inversa es exacta
    (triángulo de lados conocidos); con más, descenso cíclico rematado con la de dos. La respuesta dice dónde
    quedó cada hueso y, si algo no llega, cuánto falta y por qué.
28. **Los pesos los deduce el motor.** Cada vértice sigue a los huesos que tiene cerca (cae con la distancia a la
    cuarta), pero un hueso que queda al otro lado de la superficie (la otra pierna) cuenta como cuatro veces más
    lejos, y el resultado se suaviza sobre la malla. Al quedarse con los 4 mejores se resta el peso del quinto,
    para que dos vértices vecinos con candidatos distintos no abran una costura. La calidad se mide doblando cada
    articulación 60° (`ask skin`).
29. **El vínculo se mantiene solo.** La pose vive en el esqueleto; después de cada operación, un repaso
    (`reconcileSkins`) lleva sus matrices a las mallas, vuelve a vincular la malla si cambió de nº de vértices o
    si cambiaron los huesos, y suelta las de un esqueleto que ya no existe. Nadie tiene que acordarse de
    «actualizar el vínculo», y deshacer es gratis porque todo son datos inmutables.
30. **Las texturas van pegadas a la piel.** Se evalúan siempre en la forma de reposo: el atlas, el horneado y el
    trazador usan los triángulos del reposo (mismo orden que los posados). El trazador interpola el punto de reposo
    con las baricéntricas del triángulo deformado y lleva el gradiente del relieve al mundo resolviéndolo sobre
    las dos aristas del triángulo (no hay una matriz que valga para todo el objeto).
31. **Mirar el movimiento sin vídeo.** `look { anim }` da una hoja de fotogramas con la misma cámara y, en números,
    la trayectoria de las puntas (manos, pies, cabeza) y el punto más bajo de la malla en cada instante: lo que una
    IA necesita para ver si un pie resbala o se hunde. El visor reproduce las animaciones deformando en la GPU
    (`SkinnedMesh` de three.js) con la malla en reposo, los pesos y las matrices de cada fotograma que sirve el
    motor; la cuenta es la misma que la del motor y la del GLB.

32. **Dos trazadores, una sola matemática.** El de la tarjeta es unas treinta veces más rápido, pero no todas las
    máquinas tienen una y un sombreador no se depura con facilidad. El de JavaScript es la referencia: mismas fórmulas,
    mismos números al azar, y una prueba que compara las dos imágenes. La receta del material se resuelve antes, en
    `ir.ts`, así que ninguno de los dos interpreta lo que escribió la IA.
33. **El filtro de ruido es una red con pesos publicados,** no una propia: es la de Open Image Denoise, escrita en
    WGSL. Recibe también el color y la orientación de lo primero que se ve, y por eso no borra el dibujo.
34. **Un guion es un lote, no un modo aparte.** Cada llamada pasa por el mismo registro de operaciones, con su
    validación, sus errores y su foco; el conjunto es un solo paso del historial y se aplica entero o nada. Se
    escribe en JavaScript recortado porque es lo que cualquier IA domina, y lo ejecuta un intérprete propio porque
    el texto lo escribe un agente: no llega al disco, ni a la red, ni al motor.
35. **Se adivina el nombre, no el resultado.** Si una IA escribe `mesh.cube`, Kulture no lo ejecuta «por si acaso»:
    contesta con el nombre bueno y un ejemplo. Corregirse una vez es más barato que averiguar qué se hizo.
36. **La tela conoce su patrón.** Cada pieza guarda cómo era en plano: el estirón se mide en la dirección de los
    hilos, el dibujo del tejido sigue los pliegues y al terminar se alisa la forma sin que la tela dé de sí.
37. **Un suelo de verdad tapa al que recoge sombras.** El invisible va un pelo por debajo de la altura pedida; a la
    misma altura los dos se disputaban cada píxel y el suelo salía con aguas.

38. **Una foto se coloca sola.** Una IA no despliega UV: la imagen se proyecta desde las seis caras de la pieza (o por
    un eje, o por la tabla de UV del archivo si la trae) en metros de verdad, así que un ladrillo mide lo que un
    ladrillo. Si los bordes de la foto no casan, se repite en espejo. Color y rugosidad pedidos aparte la tiñen
    alrededor de su media en vez de taparla.
39. **Una etiqueta es una capa con sitio.** `material.decal` busca el punto en la superficie, mide la curvatura para
    decidir si enrolla y añade una capa opaca: sobre vidrio, la etiqueta no transparenta.
40. **`look` pinta al final.** Primero decide qué se ve y después evalúa el material una vez por píxel visible, con el
    tamaño del píxel, de modo que enseñar una alfombra o una etiqueta cuesta décimas y no depende del número de piezas.
41. **Un modelo de fuera entra como un objeto más.** Se pasa a los ejes de Kulture, se sueldan los vértices repetidos y
    cada nodo queda como una pieza con su origen. El ángulo de suavizado se deduce de las normales que traía. Sus UV se
    guardan en el objeto, por esquina de cara; nadie las edita. Si la malla cambia (bisel, corte, booleana,
    modificador), las UV nuevas salen de la superficie de antes, por proximidad. El mapa de oclusión se ignora: el
    trazador ya calcula esas sombras.
42. **Una hoja da sombra de hoja.** Si el recorte de una foto decide él solo la opacidad de un material, los rayos de
    sombra lo miran en el punto exacto. Con máscaras u otras capas de por medio se usa la opacidad media.
43. **Colocar es dejar caer.** Un agente no puede calcular a mano cómo descansa un lápiz en un bote. `object.drop` y
    `object.pile` simulan el peso hasta que todo se queda quieto y dejan solo el resultado: ni animación (salvo que se pida: 115) ni estado que
    guardar. Lo que importa es que al parar nada flote ni se meta en otra cosa, así que se choca con la forma de verdad
    y no con una caja o un casco: puntos de una pieza contra la superficie exacta de la otra, y aristas contra aristas,
    que es donde se tocan dos troncos cruzados. Los puntos se reparten por trozos y empiezan por los bordes de lo
    plano, que es donde se apoyan las cosas: una maceta con mil hojas tiene los que necesita en su base. Un último
    repaso con más puntos ajusta las décimas de milímetro. Mismos datos, mismo resultado.
44. **`at` es siempre del mundo.** Colgar algo de otra cosa, soltarlo o crearlo ya colgado no lo mueve: se recalculan su
    posición, su giro y su escala, y la malla no se toca. Solo si un padre estirado más en un eje que en otro lo deforma
    (ningún giro con escala explica eso) la deformación pasa a los vértices.
45. **Quitar caras mide lo que mueve.** `mesh.decimate` (`src/mesh/reduce.ts`) contrae primero lo que menos se nota, entre
    todas las mallas pedidas a la vez, y devuelve el desvío medido contra la original; `error` es un tope, no una pista.
    Sin `error` llega a las caras que se piden, salvo que se rompa: si más de medio por ciento de la superficie queda mirando al
    revés que la que tenía debajo (un pliegue o las dos caras de una tela que se cruzan, y se ven agujeros), se queda en las menos
    con las que sigue entera y lo dice.
    `mesh.remesh` (`src/mesh/remesh.ts`) es un «dual contouring» que conserva las aristas vivas de más de `sharp` grados.
46. **Una booleana viva lleva una foto de su herramienta.** El modificador guarda la malla de la herramienta y su sitio
    respecto al objeto, así que la forma sale solo de lo que el objeto lleva encima: deshacer, copiar y memorizar no
    necesitan nada especial. Tras cada operación, `src/core/live.ts` compara las fotos con las herramientas y repite las
    que hayan cambiado, primero las de más abajo en la cadena. La herramienta cuelga oculta del objeto; si se borra, el
    corte se queda como estaba y se avisa. Si algo deja de ser un sólido, se ve sin cortar y se dice por qué: nunca falla.
47. **La malla evaluada se busca por lo que dicen sus modificadores**, no por la lista concreta: mil copias iguales
    comparten una sola. Se guardan las últimas de cada malla base, con un tope de caras.
48. **Un puente se orienta solo.** Cada contorno guarda sus vértices en el sentido en que los recorrerán las caras nuevas,
    así que el mismo código hace un cuello, un asa o un agujero pasante. Los contornos con distinto número de vértices se
    emparejan por el camino más corto de todos los posibles, y la sección gira con la curva para conservar su grosor.
49. **Ocultar algo oculta lo que cuelga de él** (`isShown`). Cada pieza recuerda si estaba oculta por su cuenta.
50. **Lo que se escribe y no se usa es un error.** Todas las acciones (`do`, `ask`, `io`, `session`) rechazan los
    parámetros que no conocen y dicen cómo se llama aquí lo que se quería (`ALSO` en `schema.ts` para los parámetros,
    `HABITS` en `ops.ts` para las operaciones). Una IA que recibe un «ok» da por hecho que se ha hecho lo que pidió. Una
    operación sabe qué se escribió y qué es valor por defecto por su tercer argumento, `given`.
51. **Lo que se mide es lo que hay en la escena**: volúmenes, áreas y longitudes cuentan la escala del objeto y de sus
    padres. Los parámetros de una operación, en cambio, son medidas del propio objeto.
52. **Lo que desaparece dentro de otro no se lleva a sus hijos** (`absorb` en `live.ts`): al unir, cortar u hornear, lo que
    colgaba de la pieza gastada pasa a colgar del resultado, sin moverse, y se avisa.
53. **Un punto de control guarda su estado**, no un número de paso: vale aunque se haya deshecho y seguido por otro camino.
54. **Cada IA tiene figura además de color** (`AGENT_SHAPES`, `AGENT_COLORS`), la misma en su cursor, su tarjeta, la actividad
    y la línea de tiempo: se la reconoce sin leer y sin depender solo del color.
55. **El visor sabe de qué motor y de qué documento es cada cosa** (`engine` y `Document.uid`, que va en cada aviso). Los pasos
    se numeran desde 1 en cada documento y dos documentos pueden llamarse igual: sin esto, un visor que seguía abierto
    mezclaba lo de antes con lo de ahora. Los números de forma tampoco se repiten entre arranques.
56. **Una forma se pide una vez.** Cada pieza lleva el número de su forma (`geo`): las copias iguales comparten geometría y
    textura en el navegador. Las sombras se rehacen solo cuando cambia lo que hay, y las listas largas se escriben por tramos.
57. **Mirar lo guardado no toca el documento.** `GET /api/project` abre un proyecto aparte y lo devuelve como un estado más.
58. **Los nombres valen como se escribieron** en cualquier sitio que espere un id (`plainName`): una IA que creó «Latón» lo
    pide como «Latón».
59. **El desgaste enseña lo que hay debajo** de cada material (`underneath`): madera clara bajo el barniz, metal bajo la
    pintura, nada bajo lo que es macizo.
60. **Una copia cuesta su sitio, no su forma.** Los dos trazadores usan un árbol de dos niveles: cada forma repetida tiene el
    suyo, sin colocar, y encima va otro con las copias, cada una con su matriz (`Copies` en `render/types.ts`). Lo que se
    repite poco se coloca directamente en el mundo, que se recorre antes: el corte está en 2 000 triángulos ahorrados
    (`WORTH`, medido). Las texturas también se comparten entre copias de distinto tamaño (`TexPrep.unit` y `kin`).
61. **`look` decide primero qué se ve** (`look/raster.ts`): de una malla muy densa o muy repetida recorre el árbol y se salta
    entero lo que no toca el centro de ningún punto o ya tiene algo delante. Así cuesta según los puntos de la imagen, no
    según los triángulos de la escena. La caja y el encuadre salen de los vértices extremos (`mesh/extremes.ts`).
62. **Las copias se cuentan juntas** (`core/families.ts`): misma forma, mismo nombre con otro número y colgadas de lo mismo. Una
    IA paga cada línea que lee y trescientas iguales no le dicen nada. Lo que se dice del grupo es verdad para cada una
    (caja, tamaños extremos, lo que tienen en común), y su rango de ids se puede volver a escribir como objetivo.
63. **Lo igual se junta solo** (`core/share.ts`). Al acabar un lote se busca si cada malla, lista de pesos o juego de UV
    nuevo ya existía. El proyecto lleva una tabla de formas y los objetos dicen cuál es la suya: es el formato
    `"kulture": 2`, que solo se usa si hay algo repetido. Los archivos antiguos se abren y, de paso, se juntan.
64. **El GLB es la escena, no una foto suya.** Un nodo por objeto con su eje, su giro y sus hijos; las copias usan la misma malla
    y, desde ocho, la misma textura por tramos de tamaño del 20 %. Los espejos van a la malla y no a la escala, que muchos
    programas no la aguantan negativa. Al importar se deja la escala en la malla para que los objetos queden a 1, salvo en
    lo que se repite ocho veces o más: ahí comparten la primera y cada una lleva su tamaño. Los nodos que solo envuelven a
    otro (casi todos los programas los añaden) no se importan.
65. **El visor dibuja en bandadas** (`viewer/js/flocks.js`): desde ocho copias con el mismo material, una sola orden a la
    tarjeta. Lo transparente y lo torcido va suelto, porque ahí hace falta un orden o unas normales que la bandada no da.
66. **Un guion señala por el nombre a lo primero.** Copiar algo en un bucle con su mismo nombre daba una copia de la copia, y el
    desplazamiento se acumulaba. Ahora el nombre sigue siendo del original.
67. **Los rótulos de `look` hablan español** (`tools/make-font.py`): las letras con acento se componen con las de la propia
    fuente, y lo que no tenga dibujo se escribe con la letra más parecida, nunca con un hueco.

68. **La foto vive en una cámara** (`CameraDef.photo`), no en una acción nueva: comparar es mirar por ella. Así se guarda, se
    deshace y se renderiza con lo que ya había, y puede haber varias (de frente, de lado).
69. **La cámara no se fía del modelo** (`ref/pose.ts`). El modelo siempre empieza mal, así que cada punto del contorno pesa menos
    cuanto peor casa, y cuanto peor casa todo, más manda la vista dicha a ojo. Se mira a tres cuartos de la lista de errores:
    un bloque casa por tres lados desde muchos sitios, y lo que lo delata es el cuarto.
70. **Un arreglo se prueba antes de decirlo.** Cada `fix` es una operación entera que, hecha, sube la nota. Lo que no la sube se queda
    en `zones`, como dato.
71. **El fondo se busca desde el borde, no por el color** (`ref/cut.ts`): lo que se alcanza sin cruzar un canto es fondo aunque
    cambie de luz, y de ahí se aprende cómo es en cada sitio. Una zona cerrada con su mismo tono es un hueco. Un tono de
    fondo en sombra puede ser sombra o puede ser el objeto (plata, porcelana): los números son los mismos, así que se elige
    sombra, que es lo corriente, y se avisa en `doubts`. Sin nada más que pudiera echarla, es el objeto.
72. **Se corrige señalando.** `look { reference }` lleva una cuadrícula porque una IA acierta mal un punto en una imagen sin
    ella. Un punto vale por toda su zona, y donde no hay ningún canto manda el contorno dibujado.
73. **El contorno de la foto es una silueta más** (`{ photo }` en `mesh/outline.ts`, resuelto en `ref/trace.ts`): copiar cuarenta
    puntos de una respuesta a la siguiente orden es texto que se paga dos veces. En el torno, el eje es el centro que más se
    repite, y lo que queda al otro lado de un hueco (un asa) no cuenta.
74. **La crítica no da una nota** (`src/query/critique.ts`): da apuntes medidos en lo que se ve por la cámara (qué cara y qué
    material hay en cada píxel), ordenados por el trozo de imagen que ocupan. Una nota única invita a perseguirla; un apunte
    con su operación se arregla y desaparece. Lo que a esa distancia no llega a un píxel (un hueco de 3 mm, el dobladillo de
    una tela) no se dice. Los arreglos son discretos a propósito: un bisel de un píxel, ruido continuo sin manchas.
75. **Dos secciones distintas se unen por donde mejor casan** (`matchLoop`), no por el punto que mira a +X: en una L ese punto no
    existe y la piel salía girada 135°. Casar además punto a punto se midió y no compensaba.
76. **Una variante se guarda como órdenes, no como resultado** (`src/script/variants.ts`): probarlas cuesta lo que cueste cada
    una, porque los estados son inmutables y se parte del mismo; `keep` las vuelve a hacer sobre la escena de ahora, así que no
    pisa lo que otro agente haya hecho entretanto. Al compararlas con una foto, la cámara se recoloca en cada una: con la cámara
    puesta para otra versión acertaba 13 de 18 veces, y recolocándola, 18 de 18. Se recuerda solo la última tanda de cada agente.
77. **Las reservas protegen de los cambios, no de las miradas** (`src/core/team.ts`). Se comprueban tras cada operación con lo que
    de verdad ha cambiado, no con sus parámetros: vale igual para un guion, una booleana viva que arrastra a otra pieza o una
    herramienta futura. Reservar un grupo reserva lo que cuelga de él, y caducan solas: un agente que se cae no deja nada cerrado.
    No se guardan en el proyecto. Son voluntarias; sin ellas, pisar lo que otro acaba de cambiar solo se avisa.
78. **Deshacer es deshacer lo propio.** El historial sigue siendo uno, pero `undo` busca el último paso de quien lo pide. Si detrás
    hay trabajo de otros, el paso inverso se añade al final y solo devuelve los objetos, materiales y ajustes de escena que aquél
    cambió, siempre que sigan siendo exactamente los mismos (al ser inmutables, basta comparar la referencia). Si no lo son, no se
    deshace a medias: se dice quién los cambió y en qué paso.
79. **Los límites se aplican al final y la postura natural se busca antes** (`src/rig/limits.ts`). Un esqueleto guarda, por
    hueso, una bisagra (hacia dónde y de cuánto a cuánto se dobla) o un cono, y cuánto gira sobre su eje. `enforce` deja la pose
    dentro y cuenta lo que ha recortado; para doblar un codo en su plano gira el húmero, que es como lo hace un brazo.
    `reachWithin` prueba primero una dirección de codo natural, que viaja con el brazo y el tronco; si con ella no se llega, se
    rompe un límite o el brazo atraviesa el cuerpo, busca el giro posible más cercano. Con `pole` se respeta lo pedido mientras
    sea posible y, si no, se dice cuánto se ha apartado. Sin límites, el resultado es el de siempre.

80. **Una forma clave es lo que se mueve cada vértice, no otra malla** (`src/core/morph.ts`). Se guardan solo los vértices que
    mueve. `morph.make` ejecuta operaciones normales sobre una copia y se queda con la diferencia, así que no hay un modo de
    edición aparte ni riesgo de estropear la neutra. Si la malla cambia de vértices, las formas pasan a la nueva por el punto
    más cercano de su superficie. Las texturas, las UV y los pesos se calculan siempre en la neutra, y cada cara se corta por
    la misma diagonal con gesto y sin él (`restTriangles`): cada esquina es la misma y nada resbala.
81. **Un vértice que no ve su hueso no adivina.** Los pesos descartan el hueso tapado por la propia malla, pero desde la punta
    de una ceja el cráneo también queda tapado: la recta sale de la piel y vuelve a entrar. Si el hueso más cercano está tapado
    y gana otro, el vértice toma los pesos de la piel de alrededor. Y un hueso `rigid` se queda con lo que a sus vecinos les
    pilla fuera de su tronco (el cuello tiene un grosor; la barbilla no es cuello), comparado con lo que se sale del suyo.
82. **Un pie clavado rueda; no se le sujeta un punto** (`src/rig/play.ts`). Mezclar los giros de dos claves lleva el talón por un
    arco: resbalaba 4 cm en un paso. Sujetar un punto de la suela tampoco vale, porque la punta es redonda y el pie quedaba en el
    aire a mitad de pisada. Se mide la suela en la malla (los puntos que tocarían el suelo con el pie inclinado hacia cualquier
    lado), se gira el pie alrededor del punto que toca en cada momento y lo que queda hasta la clave siguiente es lo que se ha
    movido el suelo. `anim.plant` corre las claves lo justo (hasta un 3 % de la altura) para que ese suelo vaya siempre a la misma
    velocidad: es la que hay que darle al personaje. En las claves la pose es la guardada, bit a bit.
83. **Las animaciones pasan por las claves** (`flow`, `mixTurn` en `src/rig/rig.ts`). Con la entrada y la salida suaves en cada
    clave, un andar de cuatro claves se para cuatro veces por paso. La velocidad en una clave sale de las dos de al lado, y es
    cero si ahí se da la vuelta, así que nunca se pasa de lo que se posó. Con dos claves es igual que `smooth`.
84. **Lo que queda pasado el final de un hueso que dobla en ángulo es del siguiente** (`corners` en `src/rig/weights.ts`). El
    punto más cercano al talón es el tobillo, y el tobillo es a la vez el final de la pierna y el principio del pie: salía a
    medias y se aplastaba al doblarlo. Solo cuenta a partir de unos 45°; codos y rodillas en reposo se reparten como siempre.
85. **Cada cosa que flota choca por su cuenta** (`src/render/haze.ts`). La niebla y los volúmenes no se mezclan en una sola densidad: cada
    uno sortea dónde chocaría el rayo y gana el más cercano, y lo que dejan pasar se multiplica. Da lo mismo que sumarlos, y no hay que saber
    dónde se solapan. Una rejilla se cruza por sorteo contra su densidad máxima, sin pasos fijos: no hay capas a la vista ni un ajuste de
    precisión. En lo que ve la cámara, la luz del aire se mira siempre en un punto del tramo, elegido cerca de las lámparas y dentro de su
    cono; así un haz sale limpio aunque casi ningún rayo choque. En los rebotes se mira donde choca, repartido con la dirección que tome.
    Comprobado contra fórmulas, contra dos cuentas escritas aparte (0,1 a 0,2 %) y contra Cycles
    (el humo, celda a celda, 0,2 %; con bombillas pequeñas en niebla, 1 a 3,5 %, porque Cycles alumbra también el aire de dentro de la bombilla).
86. **Lo que tapa el humo se mide, no se sortea** (`hazeCover`), y se mezcla con el fondo antes de la curva (`develop`, `haze`). El filtro limpia
    la luz, no la opacidad: un sí o no por rayo quedaba como grano. Y dividir la luz entre lo que tapa, que es lo correcto en el borde de una pieza,
    volvía gris una llama, que brilla y casi no tapa. El color de fondo pedido se pasa a la luz que lo daría y sale exacto donde no hay nada.
87. **El fuego se ve por un lado y alumbra por otro.** Por rebotes, a una llama casi ningún rayo la acierta: alumbra con de 2 a 8 puntos de luz
    puestos donde más brilla. Además alumbra `reach` veces más de lo que se ve: con lo físico, una llama es unas cincuenta veces más clara que
    lo que ilumina, y en la foto sale quemada o a oscuras lo demás. Por lo mismo, la exposición automática se mide por la llama que se vea.
88. **El aire tiene su propio sombreador** (`override HAZE`): la misma fuente compilada dos veces. En las escenas sin aire, ese código no llega a la
    tarjeta y tardan lo mismo que antes. Los rayos de sombra de un paso se miran juntos al final (`settle`), con un solo sitio que cruza la escena.
89. **El hilo principal atiende, guarda y avisa; lo que tarda lo hacen otros** (`src/side/`). Con todo en un hilo, una vista de una IA dejaba a las
    demás y al visor sin respuesta de uno a tres segundos. Ahora un guion, una imagen o una pregunta larga van a un ayudante, con el documento
    tal como estaba al pedirlo. Funciona porque un estado no cambia nunca: nadie puede tocar lo que otro está leyendo, y no hace falta ningún
    cerrojo. Lo que cambia el documento va por turnos, cada cambio sobre el anterior ya guardado; lo que solo mira no espera a nadie, salvo a los
    cambios que haya pedido antes el mismo agente. Hay hasta tres ayudantes para lo pesado, un sitio aparte para lo que se contesta en un momento
    (las preguntas, antes que las formas que pide el visor) y un hilo fijo para el render, que lleva la tarjeta gráfica. En el comedor, lo peor que
    se para el motor pasó de 1 965 a 9 ms. La clase `Kulture` sigue contestando al momento, sin hilos: es la que usan las pruebas y los ejemplos.
90. **El documento está una vez en todo el programa** (`core/shared.ts`, `mirror.ts`). Las listas de las mallas son tipadas (`Float64Array`,
    `Int32Array`, `Uint16Array`) y, desde 2 KB, viven en memoria compartida: al acabar cada lote `share.ts` las pone ahí, y a otro hilo cruza dónde
    están, no una copia. Lo demás se refleja: cada cosa (un objeto, una malla) viaja una vez con su número, y desde entonces va solo el número, en
    los dos sentidos. Lo que era lo mismo en un hilo lo es en el otro, así que las cachés, que se guían por la identidad, sirven de un encargo a
    otro. Un solo lado decide qué se olvida, y se lo dice al otro en el mismo mensaje. Lo que no se sepa mandar (una función, una clase nueva) no
    se disimula: ese encargo se hace en el hilo principal. **Cuidado:** V8 no cuenta la memoria compartida al decidir cuándo limpiar. Se pide
    siempre con `block` o `list` (`core/shared.ts`), que llevan la cuenta y limpian; lo que un guion hace por el camino va en memoria corriente.
91. **Una versión es un número que crece en todos los hilos a la vez** (`ident.ts`). Van de ocho en ocho y cada hilo usa un resto, así que dos nunca
    dan la misma; y cada mensaje lleva la última, para que lo que se haga después sea más nuevo. Sin eso, un ayudante que arrancó antes tomaba por
    recién cambiado lo que había hecho otro. Y el visor reconoce dos formas iguales por lo que son (`shapeKey`), no por el número que les tocó.
92. **`do` se parte en pensar y guardar** (`plan` y `carryOut`). Pensar no toca el documento: devuelve qué contestar y cómo quedaría. Guardar es un
    momento y lo hace siempre el hilo principal, con su historial, sus reservas y sus avisos al visor. La imagen que se pide con un `do` se hace
    después de guardar: el siguiente puede ir trabajando ya. Si un ayudante se para a mitad, el documento sigue como estaba y se dice.
93. **Los contactos buscan en un árbol por malla, no por objeto** (`contact.ts`). El árbol se hace una vez en el espacio de la malla y cada caja se
    lleva al mundo al mirarla: mil copias comparten uno y mover algo no rehace nada. El volumen que comparten dos piezas de muchas caras se mide
    con rectas que las cruzan (dos pasadas que tienen que parecerse) y solo si no se puede fiar se calcula exacto. Un bosque pasó de más de 25 a
    4,2 s. Y las copias parecidas comparten el color medio de su textura: el estado de ese bosque para el visor, de 6,4 a 0,1 s.
94. **El tiempo es una función, no un estado** (`time.ts`). `stateAtTime(estado, t)` devuelve otro documento, tal como está en ese segundo, que
    comparte con el de partida todo lo que no se mueve. No hay «fotograma actual» ni nada que reproducir: se pide cualquier instante en cualquier
    orden, y dos agentes miran segundos distintos a la vez. Como es un documento normal, `look`, `ask`, los contactos, la crítica y el render
    valen en el tiempo sin saber que existe. Y como lo quieto es el mismo objeto, un fotograma no rehace lo que no ha cambiado.
95. **Un movimiento guarda lo que cambia, no dónde acaba** (`motion.ts`): «cien grados sobre este borde», «un metro hacia allá», «encima de la mesa».
    Las curvas de Blender guardan valores: si recolocas la puerta, la animación la devuelve a donde estaba. Aquí se recoloca, se cuelga de otro, se
    refleja, se copia, se aplica su escala o se une a otra pieza, y se sigue moviendo igual en el mundo. Va en el espacio de su padre; si cambia de
    padre, `frame` lleva el camino al de ahora, y si se hornea su malla se corrigen el eje, la bisagra y el punto que mira (`rebased`). De pie es
    siempre de pie en el mundo, cuelgue de lo que cuelgue.
96. **Lo que se coge se ata a lo que se mueve quien lo coge, no a su sitio** (`carried`). Una restricción de Blender hace saltar el objeto a la mano
    si no se le calcula la inversa a tiempo. Aquí se compara dónde estaba la mano al cogerlo y dónde está ahora: en el segundo de cogerlo la
    diferencia es nula, y al soltarlo se queda donde estuviera.
97. **Lo que cambia de un material cambia su versión según lo que vale** (`materialAt`), no según el segundo: una pantalla que parpadea entre dos
    colores se hornea dos veces, no una por fotograma.
98. **Se acusa después de confirmar** (`query/motion.ts`). Treinta instantes por segundo encuentran sospechas; un salto se confirma partiendo el tramo
    en dos una y otra vez (algo rápido se reparte; un salto, no) y un choque, midiendo el volumen que comparten. Una lista con falsas alarmas se deja
    de leer.

99. **Un pie que pisa se corrige mirando la pisada entera, no el fotograma de antes** (`rig/act.ts`). Los programas que fijan los pies van paso a
    paso y no se puede pedir el segundo 7 sin pasar por los seis primeros. Aquí se calcula, para toda la pisada, cuánto resbala en cada momento el
    punto de la suela que toca, y se le quita; por el aire, el pie pasa de lo que se corrigió en una pisada a lo de la siguiente. Vale igual con el
    camino en curva, girando en el sitio, al fundir dos pasos o en un tren en marcha. Un pie está en el suelo si lo tiene ahí todo lo que suena.
100. **Los pasos se cuentan en medias vueltas** (`rig/stride.ts`): arrancar, cambiar de paso y frenar duran un número entero de ellas, y el paso se
    alarga o se acorta lo justo para que al llegar un pie esté pisando. Dos maneras de andar se funden con el mismo pie a la vez (`step`).
101. **Los pasos salen del cuerpo, no de una biblioteca** (`rig/gait.ts`): la velocidad y la zancada, de lo que mide la pierna (el número de Froude); el
    pie rueda sobre su suela sin resbalar porque el tobillo se calcula de ahí; qué es cada hueso se mira en cómo cuelga, no en cómo se llama.
102. **Una articulación casi recta no decide sola.** De una pierna estirada sale cualquier lado, y la rodilla daba la vuelta entera en un milisegundo.
    Se dobla hacia donde está hecha para doblarse, y ni rodillas ni codos llegan a quedarse rectos de golpe: el último trecho cuesta cada vez más.
103. **Una mano que llega es un encargo, no una clave** (`rig/tasks.ts`): «a la taza, del segundo 1 al 1,7». En cada instante sale de donde la animación
    lleve la mano en ese mismo instante, así que vale andando. Todo lo que hay que decidir (cuánto se echa el cuerpo, por qué lado va el codo, cuánto
    se gira la muñeca) se decide en el sitio al que va, no en cada punto del camino, y por el camino se da una parte: es lo que quita los saltos. El
    cuerpo se echa lo mínimo, con un coste pequeño por echarse: sin él, pasaría de golpe de no agacharse a agacharse del todo.
104. **Al llevar algo manda la cosa, no la mano** (`ops/carry.ts`). Atada a la mano, una taza se balancea y acaba donde caiga el brazo. Aquí va con el
    cuerpo, derecha, y la mano va con ella: queda justo donde se dijo. Con `anim.hold` y un hueso se sigue pudiendo lo otro (una espada).
105. **Quien depende de sí mismo mira su propia pose a medias.** La cabeza mira la taza que lleva la mano, y la mano sale de la misma pose que la
    cabeza. Cada parte del cuerpo se coloca después de aquellas de las que depende, y si pregunta por el mismo instante recibe lo que ya hay hecho.
    La mano que lleva algo no lo persigue: se queda donde estaba al cogerlo, visto desde el cuerpo.
106. **El camino se busca en el suelo** (`rig/route.ts`). Los triángulos se echan en una cuadrícula con sus alturas; se pisa donde cabe el cuerpo de pie
    y se sube lo que se sube de un paso. Pasar cerca de algo cuesta más, y lo más justo que se pasa se dice. El recorrido se tensa como una
    cuerda, sin acercarse más de lo que ya pasaba. Una cosa pequeña se rodea, no se pisa; lo que se está moviendo no cuenta.
107. **Lo que cuesta se guarda por lo que lo decide** (`walked` en `time.ts`). Las pisadas dependen del personaje, de lo que le suena y de por dónde va, y
    no de que se mueva una taza: con cada orden se rehacían, y coger y llevar tardaba 5 s. Ahora, 1 s.
108. **Dos piezas iguales no son la misma si van en otro hueso** (`samePull` en `rig.ts`). Comparten malla y pesos, y la forma posada se guardaba solo
    por eso: el zapato derecho salía donde el izquierdo. Cuentan también a qué huesos van y dónde estaban al vincularlas.

109. **El visor no sabe de movimientos: reproduce una película** (`core/film.ts`, `/api/film`). Un ayudante calcula la escena en cada fotograma y manda
    solo lo que cambia (matrices, huesos, gestos, qué se ve, luz de los materiales); el navegador va de uno a otro. Repetir en el navegador las
    cuentas de los movimientos, los pies y las manos habría sido hacerlas dos veces. Una escena enorme va con menos fotogramas, no cortada.
110. **Lo que cruza a otro hilo a mitad de un lote es una copia** (`sketch` en `chores.ts`). Un estado no cambia nunca, salvo las listas de trabajo de un
    lote sin acabar: al contarle al visor cada operación se mandaba la de materiales, y como lo que ya ha cruzado no se vuelve a mandar, el
    documento se quedaba con los materiales de antes de empezar.

111. **El GLB lleva la escena, no las órdenes** (`io/glb-time.ts`). Una animación, «escena», con todo lo que se mueve tal como se ve aquí, y detrás cada
    animación suelta de cada esqueleto. Se mira a 30 veces por segundo y se quitan las claves de las que otro programa llegaría igual mezclando las de
    al lado; un giro lleva una clave al menos cada 20°, porque Blender mezcla los cuaterniones en línea recta. Lo que salta de golpe se busca
    partiendo por la mitad y lleva dos claves a 2 ms (más juntas, Blender las toma por una). Lo escondido va a tamaño cero. Lentes, luces y
    materiales van con `KHR_animation_pointer`; quien no lo entienda se lo salta. Las luces solo van si se piden: 683 lúmenes por vatio, que es lo
    correcto, quema la imagen en los visores que ya traen las suyas.
112. **Un esqueleto importado se rehace a partir de lo que deforma** (`io/gltf-rig.ts`). Un glTF no dice dónde acaba un hueso ni cuál es el reposo, y
    cada programa gira los ejes a su manera. Lo que sí es de todos es cuánto se ha movido cada articulación desde que se vinculó la malla: con
    ese movimiento se rehace la pose de Kulture y sale la misma malla, hasta la millonésima. La punta se deduce: el hueso siguiente por el medio
    del cuerpo o, en el último, lo más lejano que mueve. El reposo sale de las matrices del vínculo, no de la postura en que viene. El frente, de
    la simetría y de los pies.
113. **Todos los cuerpos usan los mismos nombres** (`rig/roles.ts`). Al importar, `mixamorig:LeftHand` pasa a ser `mano.l`: así valen para cualquiera
    las órdenes, los límites y reflejar una pose. Se decide por cómo está hecho, no por cómo se llama. El nombre que traía se guarda (`source`) y
    con él se exporta; quien lo use aquí recibe un error que dice el nuevo.
114. **Los pesos que trae una malla son suyos** (`mode: "own"`). No se pueden volver a deducir, así que al cortarla o suavizarla cada vértice nuevo
    toma los de la superficie de antes en ese punto, y al cambiar los huesos cada peso busca el suyo por el nombre.

115. **Una caída grabada es un movimiento más** (`Move.fall`, `physics/record.ts`). Se simula una vez, al pedirla, y queda en pocas claves: el centro de
    masas va por una curva (un vuelo entero cabe en una) y el giro, seguido; ninguna se aparta de lo simulado más de lo que se nota. Va contada desde
    donde estuviera el objeto, así que se puede mover, colgar de otro o copiar en espejo y cae igual, y la leen sin saber de física el visor, el GLB y
    `ask motion`. Para que se vea bien, la simulación va con pasos más cortos y sin los frenos que ayudan a colocar: de 8 m llega cuando debe y bota lo
    que debe (3 % de error). Lo que alguien lleva sale con la velocidad que tenía.

116. **Copiar una animación es copiar lo que se ve** (`rig/retarget.ts`). Brazos y piernas acaban apuntando a donde apuntan los otros, así da igual que uno esté en
    cruz y otro con los brazos caídos; el tronco, la cabeza y los pies giran lo que giran los otros desde estar de pie. La cadera va en proporción a las
    piernas y la altura la mandan los pies: el que toca el suelo en uno lo toca en el otro.

117. **Un vídeo es un trabajo de fotogramas sueltos, no un render largo** (`src/video/`). El plano (`shot.ts`) dice qué escena toca en cada fotograma y desde dónde;
    el rodaje (`shoot.ts`) los calcula uno a uno con el mismo trazador, los apunta y los codifica. Al ir sueltos, un render de otro agente se cuela entre dos;
    se puede parar, y lo hecho se guarda en disco con la huella de la escena y los ajustes (`kept.ts`): pedir lo mismo otro día sigue por donde iba y sale el
    mismo vídeo (con el procesador, byte a byte; la tarjeta redondea según cómo reparta las muestras, y puede cambiar un escalón de algún píxel). Lo que en un vídeo tiene que ser igual en todo el plano se decide al empezar: la exposición (medida en cinco fotogramas; tras un
    corte, otra vez), el encuadre si no hay cámara (uno que valga de principio a fin, o que vaya con quien se aleja, suavizado) y el dibujo del ruido, que no
    cambia de un fotograma a otro: lo quieto sale exactamente igual y no parpadea.

118. **El codificador es propio** (H.264 básico y MP4 en `src/video/{encoder,predict,search,transform,deblock,bits,mp4}.ts`). Un programa de vídeo aparte pesa más que Kulture
    entero y no está en todos los equipos. Lo que escribe lo descodifica ffmpeg sin un bit de diferencia con lo que cree el codificador, y ocupa algo menos que x264 con
    el mismo perfil. Va por grupos de 24 fotogramas que no se apoyan en los de antes: por ahí se reparte en hilos (sale lo mismo con los que sea), se
    retoma y se salta al verlo. La portada va dentro del archivo.

119. **De un vídeo se cuenta lo que no se puede ver** (`watch.ts`). Cada fotograma se compara en pequeño con los de al lado, y de ahí salen saltos, tirones al repetirse, ratos
    quietos, oscuros o quemados, y quién se sale o queda cortado, siempre con su segundo. El parpadeo se mide como lo que va y vuelve, contando solo cambios
    pequeños: lo que pasa por delante mueve mucho unos pocos píxeles y el ruido, un poco casi todos. En la hoja van los fotogramas que más cuentan, repartidos por
    lo que cambia y no por el reloj.

120. **Una vuelta de plato es la cámara dando la vuelta con sus luces** (`turned` en `shot.ts`). Es lo mismo que girar la pieza bajo unas luces quietas, y no hay que recolocar ni una
    malla. Las luces que cuelgan de un objeto se quedan con él. Con la cámara dentro de una habitación gira ella sola: el sol tiene que seguir entrando por la ventana.

121. **Lo que no se mueve se coloca y se sube una vez** (`render/stage.ts`, `Forest`, `Ground`). Preparar el comedor costaba 0,94 s por fotograma, aunque solo se moviera la cámara.
    Ahora las listas son las mismas de un fotograma a otro y se tocan solo los tramos de lo que ha cambiado; el árbol que junta las piezas se rehace, que es
    pequeño. En la tarjeta, igual: se escriben esos tramos. Para eso los nodos van en el orden del árbol, cada pieza siempre en su sitio. Queda en 0,13 s.

122. **La red del filtro, por bloques** (`gpu/net.ts`). Una convolución tarda en ir a por los datos, no en multiplicarlos: calculando 4×4 píxeles por invocación, con el texto del
    sombreador desenrollado y los pesos ya sumados donde se amplía, da lo mismo nueve veces más rápido (a 1280×720, de 335 a 36 ms por pasada). Con 16 bits se
    aparta además la mitad que antes de la cuenta en 32.

123. **Con el obturador abierto, cada camino ve la escena de su instante** (`render/motion.ts`, `render/shutter.ts`, `wgsl/motion.wgsl`). La estela no se añade después: sale de sumar caminos,
    y con ella las sombras, los reflejos y el desenfoque movidos. `shutter.ts` mira la escena en 17 momentos y aparta lo que cambia. Lo que se mueve entero va como copia con otra matriz en cada
    momento, y entre dos el giro gira: una rueda no se encoge. Lo que se deforma guarda sus triángulos en los momentos que hagan falta. Las cajas del árbol van de la de abrir a la de
    cerrar. La cámara y las luces, igual. Una escena quieta no pasa por aquí: sale bit a bit como antes y no tarda más (en la tarjeta es otra versión del sombreador, como el aire).
    La prueba es la definición: la foto movida, contra la media de muchas fotos quietas.

124. **`moving` es una animación de mentira de un segundo.** Para una foto movida no hay que animar nada: lo que dice va a `anim.tween` sobre una copia de la escena, y el
    obturador se abre y se cierra con ella. En vídeo la estela va puesta (medio fotograma, como en el cine), menos en el ensayo; la vuelta del plato no deja.

125. **Mil copias distintas son una textura y mil tonos** (`ownTone`, `wholeTone`). Con `pieces: { by: "object" }` cada copia cambia de tono, de trozo de dibujo o, con `colors`, de color. El render lo
    calcula todo en cada punto; el visor y el GLB comparten la textura de la copia más clara de cada color y multiplican. El trozo de dibujo, ahí, es el mismo para todas.
126. **Los colores que no son pigmento, con sus cuentas** (`render/thinfilm.ts` y sus gemelas en `bsdf.wgsl`). La lámina fina (`film`: pompas, aceite, acero calentado) usa la fórmula de Belcour y Barla, la de glTF, con dos arreglos que la acercan
   a la óptica exacta: Fresnel de verdad en sus dos caras y el blanco de la pantalla. Comparada con sumar la interferencia onda a onda, se aparta 0,003 de media de frente y 0,010 a 53°, sobre los 0,08 que devuelve una pompa. El vidrio que separa los
   colores (`dispersion`) elige un color del espectro para cada camino, la primera vez que cruza uno, y se queda con él: cuesta lo mismo que un vidrio normal y de media no cambia la luz.
127. **El suelo invisible es el del entorno.** Con `background: "environment"`, quien lo ve en un espejo, a través de un vidrio o de rebote ve lo que hay ahí en el entorno, con sus sombras: su color es lo que se ve en esa dirección entre la luz que le llega sin nada
   encima (`floor.sky`, en `scene.ts`). Su sombra se guarda por canal, así que al sol sale del color del cielo, y recoge también la luz que le devuelven los objetos: una caja roja tiñe el suelo y una pantalla encendida lo alumbra (hasta 100 veces lo que
   tenía). En un fondo transparente solo cabe lo que oscurece. Cuesta un rayo más por muestra de suelo: un 10 % en una foto con mucho.
128. **En la tarjeta, lo grande se llama desde un solo sitio.** Lo que se usa en cinco sitios se copia entero en los cinco: el intérprete de máscaras era más de la mitad del sombreador. `surfaceAt` da de una pasada la superficie y la pendiente de su relieve (en `GRAD`),
   con una sola llamada a la máscara. Compilar bajó de 10 a 5,6 s, que es lo que espera la primera foto. Quitar al compilar lo que la escena no usa (vidrio, piel, fotos), en cambio, no gana ni un 5 % al trazar: no vale la pena tener más versiones.
129. **Una capa puede llenar el relieve de las de debajo** (`fill`). Las alturas se suman siempre, y con eso no hay forma de hacer un charco: el agua no sigue los granos del asfalto, los tapa. `fill` multiplica lo acumulado hasta ella por lo que deja sin llenar, también el
   relieve de las fotos, lo torcido de las losas y las juntas, que por eso se ponen antes de la primera capa que llene.
130. **Los modificadores, en un módulo que no conoce el documento** (`core/modifiers.ts`). Ahí está qué lleva cada uno, cómo se aplica, de qué otros objetos depende y qué le pasa al meter una matriz en la malla. De lo que depende guarda una foto (la malla de la
   herramienta, la curva) y `live.ts` la pone al día tras cada operación: la forma de un objeto sale solo de lo que él guarda, así que deshacer es gratis y mil copias la comparten. Se evalúa paso a paso con memoria: cambiar el último no repite los de antes.
131. **La veta va con la pieza** (`flat`). Las texturas se calculan en el espacio, y una tabla doblada enseñaría vetas cortadas a través. Cada paso de la pila lleva, junto a la malla, la misma con sus mismas caras sin doblar, y es ahí donde se lee el dibujo. Lo que
   dobla (`curve`, `deform`, `lattice`, `wrap`) mueve solo la primera; lo que cambia caras las cambia en las dos.
132. **Una figura recuerda con qué medidas se hizo** (`Obj.source`). Por eso un raíl sigue a su curva (`followSources`, en `ops.ts`, la rehace con la curva nueva, sin moverla si se han movido juntas) y `mesh.remake` cambia el radio de una pata sin deshacer lo de después.
   Al editarla a mano queda señalada: ya no se rehace sola, y se dice por qué. Las operaciones que dan forma lo declaran (`shapes`), y sus parámetros son los de `mesh.remake` (`more`), sin escribirlos dos veces.
133. **Alrededor de un corte, lo redondo se sigue viendo redondo** (`mesh/soft.ts`). Lo curvo se ve liso porque cada esquina mira hacia la media de sus caras; al cortarlo salen esquinas en mitad de una cara, donde esa media es plana, y un agujero en una esfera cromada
   quedaba con un cerco dentado. Quien corta (booleana, grabado, planos, anillos) dice de qué cara sale cada una, y se apunta en la malla (`soft`) hacia dónde miraba la de antes en ese punto, solo donde se aparta más de 0,15°. Va con ella al girarla, doblarla o
   guardarla. Lo mismo guarda el sombreado que traen los modelos importados: en el casco de prueba de Khronos se perdía en el 18 % de las esquinas.
134. **Un dibujo se marca en su plano** (`mesh/imprint.ts`). La malla se mira desde el dibujo (o desplegada, si se enrolla), cada cruce del contorno con una arista se calcula una vez y cada vértice nuevo es una mezcla de los de antes, así que otra malla con las mismas
   caras se corta igual. Los casos en que el contorno pasa justo por un vértice no se tratan: el dibujo se gira una diezmillonésima y las astillas que salen se cierran al final. Dónde cae y si la superficie es redonda lo dice `query/spot.ts`, el mismo de las calcomanías.
135. **Un componente es un grupo que recuerda su guion** (`core/component.ts`, `ops/component.ts`). Es lo que en Blender hacen los nodos de geometría, en el lenguaje que una IA ya escribe. Se ejecuta en una escena aparte (`Tx.trial`), con él en el origen y lo de fuera visto
   desde él, y solo si acaba bien se pasa a la de verdad: un guion no puede tocar lo que no es suyo. Guarda cómo salió cada pieza (`made`): comparada con cómo está, dice qué se ha cambiado a mano, y al rehacerlo se vuelve a poner. Las piezas conservan su id por el
   nombre que les da el guion, y las que salen iguales siguen siendo la misma malla. Apunta lo que mira de fuera (`reads`) y, si cambia, se rehace; si no puede, se queda como estaba y se dice. Sus parámetros salen del propio guion (`script/recipe.ts`): lo que coge de
   `args`, y los comentarios del principio.
136. **Lo ya hecho son guiones** (`src/parts/*.js`, `component.create { kind }`): sillas, puertas, escaleras, engranajes. No hay código aparte para ellos: se leen, se cambian y se copian como los de cualquiera. Cada parámetro se prueba en sus extremos
  . Dentro de un guion, `ask` contesta sin redondear a milímetros (`precisely`): sus números son para hacer cuentas.
137. **La vista rápida no repite cuentas, y dice qué parpadea** (`look/raster.ts`, `look/render.ts`). Se mira en cuatro puntos por píxel, pero el color y la luz se calculan una vez si los cuatro
    son de la misma cara o de caras del mismo material que miran casi igual; solo donde algo se junta (una arista, un contorno) se hace de cada uno. Los dibujos borrosos, cada cuatro píxeles; los que tienen
    cantos, en todos (una máscara nueva cuenta como de cantos mientras no esté en `BLURRY`). El relieve, con tres alturas a lo largo de la cara en vez de seis. De cada fila de un triángulo ancho, solo el tramo que cae dentro.
    La memoria se reaprovecha de una vista a la siguiente de la hoja. Con eso una hoja cuesta la mitad y sale la misma imagen.
    Al rellenar se apunta gratis cuándo dos objetos distintos tienen una cara **en el mismo sitio y mirando al mismo lado** (`watchTies`, `clashesIn`): eso se ve a rayas, en `look` y en el render, y quien
    no mira de cerca no lo descubre. Se avisa en `look` y en `critique` con la orden que lo arregla (sacar la pequeña un milímetro). No cuentan apoyarse (miran a lados contrarios), lo que queda tapado, dos cosas del
    mismo color liso ni la línea en que dos superficies se cruzan.
138. **Una raya más fina que el píxel se ensancha y se aclara** (`lineWidth`, en `tex/eval.ts` y `texture.wgsl`). La junta de un parqué mide medio milímetro: de lejos, o el punto cae en ella (negro) o no, y el suelo sale lleno
    de puntos que en un vídeo titilan. Se dibuja del ancho del píxel y más tenue en la misma medida, así que oscurece de media lo mismo. En los ladrillos cada junta se ensancha por su eje; la que queda paralela a la cara,
    detrás de ella, no: no se vería por grande que fuera el píxel.
139. **Quien anda lleva apuntado el suelo que pisa** (`rig/relief.ts`, `ops/climb.ts`, `Move.relief`). Al dar la orden se toca el suelo desde arriba a lo largo del camino, bajo cada pie, y se guarda un perfil
    con los puntos justos: un canto son dos puntos a la misma distancia. El camino va llano, a la altura del sitio del que sale, y el cuerpo sube con el perfil suavizado: repartir la altura en lo que mide un peldaño da
    justo la recta que pasa por el medio de cada uno. Donde sube o baja va algo agachado, o la pierna que queda más abajo no llega. Si luego se mueve la escalera hay que repetir la orden.
140. **Lo que hace el pie en llano lo hace sobre el suelo de verdad** (`rig/act.ts`, `Land`). Cada pisada mira una vez en qué se posa (`landingOn`): entera en su peldaño si cabe y, si no, con la puntera separada del canto que sube y
    asomando por el que baja; en una cuesta, inclinada como ella. El rodar del talón a la punta se calcula en el suelo llano del esqueleto y se lleva entero a ese otro. De una pisada a la siguiente (`archOver`) se elige el
    paso más natural que libra los cantos: al subir, primero hacia arriba y luego hacia delante; al bajar, al revés; en una cuesta, el de la animación. Quedarse atrás tiene precio, porque estira la pierna y tira de la cadera.
141. **En una escalera se da un paso por peldaño, y se llega a ella en el momento justo** (`pacedOver`, en `rig/stride.ts`). Se sube con unos pasos hechos a la medida del peldaño (de dos en dos si corre), y lo que se anda antes se cuadra:
    a paso fijo siempre hay un instante, a menos de un paso, en que cambiar de unos pasos a otros deja los pies en mitad de los peldaños. Lo que sobra se arregla después del último tramo.
142. **Los dedos se buscan en la piel** (`rig/handshape.ts`, `rig.fingers`). Se mide lo que hay de la muñeca a cada punto andando por la malla, solo por la piel que lleva esa mano: cada punta es un máximo, y bajando desde ellas, donde se
    juntan dos está el pliegue. De lo que asoma cada dedo salen sus nudillos por proporciones. El pulgar es el del extremo cuyo pliegue queda más cerca de la muñeca. Cuáles son los dedos de un esqueleto ajeno se mira igual, en cómo está hecho
    (`handOf`), no en cómo se llaman.
143. **La mano se cierra tocando, no con una pose guardada** (`closeOn`, en `rig/fingers.ts`). Al dar la orden, cada articulación se dobla, de la palma a la punta, hasta que la falange toca la cosa. El pulgar prueba treinta maneras de ponerse y se
    queda con la que lo deja enfrente de las otras puntas, igual de lejos del medio, sin atravesar los demás dedos; sobre algo fino, encima de ellos. Lo que gira cada hueso se guarda en el movimiento (`Move.curl`): por el camino la mano va
    abierta, se cierra en el último tercio y, al soltar, se abre antes de irse.
144. **Un gesto es un campo, no una escultura** (`rig/face.ts`, `rig.face`). Se sabe dónde están los ojos (dos bolas delante) y la boca, y de ahí, con las medidas de esa cara, cuánto se mueve cada punto de la piel en cada gesto. Vale para cualquier cabeza y
    para lo que lleve pegado, sin pesos ni esculpir. La boca se abre de verdad: una rendija que entra, con sus dos labios. Se guardan como formas clave normales: se cambian, se exportan y se animan como las demás.
145. **Los párpados y los ojos son huesos que no tiran de la piel** (`Bone.apart`). Un párpado es un gajo macizo que gira sobre el ojo: a medio cerrar sigue pegado a él, cosa que una forma clave no haría. Al vincular sola una malla, esos huesos no cuentan, y los que van al
    final de la lista no obligan a volver a deducir los pesos de nadie.
146. **Una animación puede sumarse** (`Play.adds`): sus giros se componen con los de debajo y sus gestos se añaden. Así se habla sonriendo, y se parpadea con sueño. Los pies no la cuentan, y una que se repite sin fin no alarga la escena.
147. **De un texto a la boca, letra a letra** (`rig/speech.ts`). En español la letra dice el sonido; en inglés se aproxima, que para los labios basta. Lo que se ve al hablar es cuándo se cierra la boca, cuándo se redondea y cuándo se abre; entre un sonido y otro pasa sin pararse.
148. **La luz que pasea por dentro de un sólido solo choca con él** (los dos trazadores). Lo que tenga metido (un ojo, un hueso, la ropa) no se traga su luz: dejaba cercos grises en la piel. Igual que en Cycles.
149. **Dos piezas de piel encajadas se pasan la luz** (los dos trazadores). Si la que sale de una da por dentro con otra, estaba metida en ella: sigue paseando por la segunda desde donde salió. Un brazo encajado en su hombro se ve como si fueran una sola malla, que
    es como los agentes montan las cosas.
150. **Los ruidos de lo que se mueve no se guardan: se sacan cada vez** (`sound/events.ts`, `sound.foley`). Un pie suena cuando deja de bajar; una cosa, cuando su velocidad cambia de golpe más de lo que explica la gravedad. Lo que suena depende del material y del tamaño.
    Cambiar la animación cambia el sonido, sin que nadie tenga que acordarse.
151. **Los ruidos corrientes se hacen con cuentas** (`sound/make.ts`): un golpe es un puñado de tonos que se apagan y un chasquido, y con el material y lo que mide ya se sabe cuáles. Sin buscar grabaciones ni licencias, y el mismo encargo suena siempre igual. (Rehecho en la 425: ya no son un puñado de tonos.)
152. **La mezcla sale bien sola** (`sound/mix.ts`, `sound/track.ts`): se oye desde la cámara, se mide como la tele (LUFS) y se deja a un volumen corriente, con los picos sujetos. Quien la pide no tiene oídos: lo que importa se le dice en números.
153. **Una voz grabada se casa con su texto estirando lo que se esperaba oír** (`sound/align.ts`). Se sabe qué se dice y lo que suele durar; se oye cuándo es fuerte, cuándo silba y cuándo calla. El camino más barato entre los dos dice cuándo cae cada sonido.
154. **El codificador de audio también es propio** (AAC-LC en `sound/aac.ts`; las tablas, del estándar, en `sound/tables.ts`), por lo mismo que el de vídeo. Solo ventanas largas: a este caudal un golpe seco apenas se adelanta. ffmpeg solo hace falta para abrir archivos que no sean WAV.
155. **Cambiar el sonido no vuelve a calcular la imagen** (`readMP4`, `video: { sound }`): los fotogramas se sacan del archivo tal cual y se monta otra vez.
156. **Los subtítulos salen de lo que se dice** (`Play.says`, `video/titles.ts`). `anim.say` guarda cada palabra escrita con su hora; los subtítulos solo guardan su aspecto, y el texto se saca cada vez. Nadie tiene que transcribir ni cuadrar nada.
157. **Las letras se dibujan sobre el fotograma ya revelado**, con sus contornos y el borde suave, a la medida de cada imagen: no pasan por el trazador ni les afecta la luz. Las medidas van en partes de la imagen (en vertical, del ancho).
158. **Lo que no se va a poder leer se dice** (`Titles.notes`): letras pequeñas, poco tiempo, dos textos encima, y el contraste con lo que tienen detrás, medido en los píxeles de verdad.
159. **Un fundido entre cámaras son dos fotogramas mezclados** (`Shot.mixed`): cada uno con la exposición de su plano. Lo que cambia a propósito (un fundido, un rótulo que entra) no cuenta como salto ni como imagen oscura.
160. **Un GIF es otra manera de guardar lo mismo** (`video/gif.ts`): una sola paleta para todo, tramado fijo para que no hierva y, de cada fotograma, solo lo que cambia.
161. **El humo y el fuego que se mueven son la misma receta en otro segundo** (`VolumeDef.flow` y `now`, `volume/recipe.ts`). El ruido del que salen sube, y el ancho que lo retuerce va más despacio: por eso los bollos se deshacen al subir. No hay que calcular los segundos de antes, así que se
    puede pedir cualquiera, y dos veces el mismo es igual. Cuánto tapa sale de la receta quieta: si se midiera en cada fotograma, la imagen latiría.
162. **Una forma que cambia se guarda como unas pocas formas clave** (`soft/film.ts`). Una bandera son cien posturas, pero casi todas son mezcla de unas decenas: se buscan (componentes principales) y se guarda cuánto hay de cada una en cada instante. El trazador, la estela, el visor y el GLB ya saben
    de formas clave, así que no hay nada más que enseñarles. Llevan `~` delante: no son gestos que nadie vaya a pedir. Lo que la pieza hace entera (caer, girar) va aparte, como un movimiento.
163. **Lo blando se calcula en una rejilla que lleva la malla dentro** (`soft/solver.ts`). Da igual cómo esté hecha la malla, y un modelo de cien mil caras cuesta lo mismo que un cubo. Lo que choca son puntos de la superficie de verdad, no la rejilla.
164. **Cuánto cede se pide por lo que se ve** (`give`): qué parte de su alto se aplasta por su peso. De ahí sale la rigidez, a cualquier tamaño; nadie acierta un módulo de Young a ciegas.
165. **El viento es aire que se mueve, no un empujón** (`blow`, en `cloth/solver.ts`): cuenta lo que la tela ya se mueve y lo que le da de cara, y lleva remolinos que viajan con él. Eso es lo que hace ondear.
166. **Un recipiente se llena cortando sus paredes, no simulando** (`mesh/vessel.ts`). Desde el fondo se anda por la malla sin pasar del nivel: si se llega a un agujero, se saldría; si lo recorrido mira hacia fuera, es la pared de fuera y el nivel pasa del borde. Lo mojado, con su tapa, es el líquido.
167. **La luz sabe en qué está metida** (`solid` y `liquid`, en los dos trazadores). El líquido se mete dos décimas de milímetro en la pared y ahí manda el vidrio: su borde se pasa por alto, y la cara de dentro del vaso se calcula de vidrio a agua. Sin eso, entre los dos se ve una lámina de aire plateada.
    Lo mismo vale para lo que esté sumergido: refleja menos, que es por lo que lo mojado se ve más oscuro.
168. **Lo que lleva una luz delante es una tabla que la multiplica** (`light/pattern.ts`; `dress` en `render/lights.ts` y `dressOf` en `lights.wgsl`). Una persiana, unas hojas, una imagen o el catálogo de una bombilla (IES) son lo mismo: cuánto sale hacia cada lado. No hay geometría que cruzar, así que la sombra
    no trae ruido, y un catálogo reparte los mismos vatios: de media sale 1. Los dibujos se repiten sin costura, porque los del sol cubren la escena entera.
169. **La ropa se corta con los brazos abiertos y se devuelve a su sitio con los pesos de la piel** (`cloth/wear.ts`, `ops/wear.ts`). El corte es una superficie alrededor del cuerpo, dibujada en una rejilla: la sisa y la entrepierna salen solas, sin patrones ni costuras. Con el brazo caído la manga se fundiría con el costado,
    así que se abre la postura, se corta, se deja caer la tela y se deshace el giro de cada punto. Lo que sujeta la prenda (cinturilla o cuello) va ceñido y clavado; lo demás cuelga. Una camiseta metida en el pantalón se recoge en la cintura y deja de contar como cuerpo.
170. **La piel que tapa una prenda se aparta mientras la lleve** (`Morph.worn`, `coveredBy` en `rig/bind.ts`). Es una forma clave más, pero su peso lo pone la ropa: vale 0 si la prenda no se ve, desaparece con ella y ninguna animación la toca. Así no asoma al moverse y no se borran caras del cuerpo.
171. **Un hueso que se ve hacia fuera es de otra parte** (`rig/weights.ts`). Cerca no basta: la mano que cuelga está a dos dedos de la cadera. Cuenta entero el que queda hacia dentro de la piel; el de fuera, solo junto a la articulación que los une; y nada aquel al que solo se llega dando un rodeo largo por el esqueleto.
172. **El agua son partículas que una rejilla no deja comprimir** (`fluid/solver.ts`: APIC con la superficie a su distancia justa, para que un vaso en calma quede plano). Las paredes no se redondean a la rejilla: de cada cara se mide lo que se ve desde las dos celdas que la comparten, y ninguna partícula cruza un triángulo. Por eso un vidrio de 2,5 mm
    aguanta con celdas de 5. Lo que está apretado de más se suelta poco a poco: sin eso el nivel baja con el tiempo.
173. **Un chorro que no toca nada cae por su fórmula** (`flight`). Solo pasa a ser agua simulada al llegar a algo. Sale liso, se afina al acelerar como uno de verdad y no cuesta nada.
174. **La piel de un líquido son lentejas, no bolas** (`fluid/skin.ts`): cada partícula se aplasta como estén repartidas las de su alrededor. Junto a una pared se le ponen detrás otras hasta pasarla, y el borde se lleva al vidrio. Un hueco al que el aire no llega sin cruzar una pared no es hueco. Cada fotograma es independiente: se reparten entre hilos (`skins.ts`) y el documento espera.
175. **Lo que cambia de caras se guarda fotograma a fotograma** (`core/flow.ts`, `Obj.flow`): vértices y cuadros en enteros. `mesh` es cómo queda al final, así que quien no sabe del tiempo ve el vaso lleno, y al acabar es la superficie exacta de `fluid.fill`: la que cae va hacia ella mientras se aquieta.
176. **Los detalles esculpidos viven en la subdivisión, en los ejes de la superficie** (`mesh/relief.ts`, campo `relief` del modificador). Cada nivel guarda cuánto se aparta cada vértice de donde lo deja la división: a lo largo, de lado y hacia fuera. Al mover la forma grande van con ella, sin modos ni «reproyectar». Valen mientras no cambien las caras de debajo; si cambian, se dice.
177. **La malla se afina donde pasa el pincel, y por la curva** (`detail`, `rounded` en `mesh/refine.ts`). El vértice nuevo no va en medio de los otros dos sino donde sugieren sus normales; si no, al esculpir una esfera de pocas caras salían a la luz sus planos. Las aristas vivas siguen rectas.
178. **Los demás formatos se cuentan desde glTF** (`fbx-in.ts`, `fbx-out.ts`, `usd.ts`). Un FBX que entra se traduce a glTF y sigue el camino de siempre; lo que sale parte del GLB que ya se sabe escribir. Así esqueletos, gestos, copias, texturas, cámaras y la escena en movimiento valen en todos sin escribirlos tres veces.
    En ese paso cada triángulo lleva apuntada su cara (`kultureFaces`; al entrar, `FB_ngon_encoding`), y los cuadros salen y entran como cuadros.
179. **Desplegar es cortar, tumbar y repartir** (`mesh/unwrap.ts`, `ops/uv.ts`). Se corta por las aristas vivas o por donde se diga; un tubo o una bola se abren por el camino más corto; cada trozo se tumba guardando los ángulos (LSCM) y luego igualando tamaños (ARAP), y si aun así se estira más de `stretch`, se parte en dos por la mitad. Hacen falta los dos pasos: sin el primero, una pieza entera deja triángulos del revés. Todo va en metros, así que el grano es el mismo en todas partes.
180. **Una esquina se redondea con la esfera que toca a sus aristas** (`mesh/corners.ts`). Su centro se proyecta a la misma distancia en todas ellas: con tres aristas hay una sola solución y lo que corta en cada cara es justo el arco que entra y sale sin quiebro; con más, la que mejor cuadra, corregida poco a poco desde el borde. Las costuras de una cara partida no son aristas: el corte las cruza.
181. **Las uniones que siempre tiran se resuelven de una vez** (`physics/joints.ts`). Pasada a pasada, como los contactos, una bola pesada estira una cadena fina: el error viaja un eslabón por vuelta. Su matriz es estrecha (cada unión solo se cruza con las que comparten cuerpo) y se parte en L·Lᵀ cada vez; los topes, las cuerdas y los contactos siguen yendo por pasadas y se encuentran con ella en cada una. Se monta de nuevo en cada parte del paso, porque la fuerza cambia de dirección con cada eslabón, y lo muy tenso pide pasos más cortos (`hum`). Diez mil veces más peso al final, y se separan menos de una milésima.
182. **Lo que va por su cuenta es un cuerpo de masa infinita con velocidad** (`World.addDriven`, `ops/linked.ts`). Su camino sale de mirar la escena en el tiempo; de un personaje, un cuerpo por hueso, con las caras que más lleva. Lo dormido se despierta antes del golpe, no después: dormido lo absorbería como una pared.
183. **Una rotura reparte el espacio, no la malla** (`mesh/shatter.ts`). Celdas de Voronoi con las paredes torcidas por un campo suave que es el mismo para todas, cortadas con la booleana exacta: los trozos suman justo el volumen de antes. Conservan el origen del entero, así que la veta y la foto siguen de uno a otro. Al chocar, lo que se rompe no aguanta el golpe: quien lo da sigue casi como venía.
184. **Lo blando se busca a sí mismo como era al empezar** (`soft/solver.ts`). Para saber si un punto de una se ha metido en otra que está deformada, se mira en qué tetraedro ha caído, se lleva a la forma de partida, donde la superficie más cercana se encuentra con un árbol que no cambia, y se trae de vuelta. Lo duro entre lo blando es un centro y un giro que contestan a las mismas preguntas (dónde está un punto, cuánto pesa ahí, empújalo), así que un solo empujón (`shoulder`) vale para cualquier pareja. Sacar lo que ya estaba metido no cuenta como velocidad.
185. **Un dieléctrico refleja con la fórmula exacta de Fresnel** (`bsdf.ts`, `bsdf.wgsl`). La de Schlick se queda un 6,6 % corta con un plástico (índice 1,5), y se nota donde el color es oscuro: contra Cycles, un barniz salía un 10 % apagado. Su energía va en una tabla por índice (`dielectric`). El metal sigue con Schlick, que con sus colores acierta. Con esto, seis materiales en una habitación quedan a menos del 1 % de Cycles, y la habitación entera, al 0,3 %.
186. **El vidrio esmerilado no pierde luz** (`glassKeeps`). Contando un solo rebote entre sus asperezas, con rugosidad 1 se quedaba en un tercio; se divide por lo que queda, según ángulo, rugosidad, índice y cara. En un horno blanco devuelve 1.
187. **Cáusticas sin trucos** (`caustics` en `render`). El vidrio macizo tapa la luz directa y es el camino, desviado, el que llega a la lámpara, con su peso entero: no se cuenta dos veces ni hace falta mapa de fotones. El vidrio de Cycles y el nuestro, con su mancha de luz en el suelo, quedan a menos del 0,5 %. De paso, la sombra rápida del vidrio cuenta lo que rebota entero al salir desde dentro: una bola blanca metida en vidrio devolvía un 4 % de más.
188. **Lo que cuelga es una cuerda, no una cadena de muelles** (`rig/swing.ts`, `anim.swing`). Un punto con peso por hueso, los largos fijos, y cada muelle hacia el sitio que le da la animación, no hacia donde vaya el hueso de encima: así el vaivén no crece de hueso en hueso. Se calcula una vez sobre lo que el personaje ya hace y queda como una animación que se suma: el visor, el vídeo y el GLB no se enteran de nada nuevo. `rig.bind { without }` deja fuera los huesos que no deben tirar de una malla.
189. **La crítica mira también el color** (`palette` en `query/critique.ts`), sin contar la luz: la silueta contra lo que tiene detrás (distancia en Lab), el reparto de claros y oscuros y los colores vivos por familias. Los arreglos apartan el fondo, no el sujeto, y apagan los colores que menos ocupan.
190. **USD se lee con lector propio** (`io/usd-read.ts`: texto y binario al mismo árbol; `io/usd-stage.ts`: junta capas; `io/usd-in.ts`: a glTF). El de three.js no lee referencias en binario ni la mitad de los tipos. Una pieza es una pila de opiniones, de la que más manda a la que menos (lo suyo, lo heredado, la variante, la referencia, la carga, lo especializado); cada opinión sabe desde qué archivo se dijo y a qué sitio ha ido a parar su camino, y con eso se traducen materiales, esqueletos y tiempos. Sin variante elegida va la primera, y se avisa. La verdad con la que se compara sale de `pxr`, que viene dentro de Blender. Los tamaños se acotan por lo que ocupa el archivo: un USD roto da un motivo, no se come la memoria.
191. **La luz de USD es brillo por metro, no vatios**: vatios = π · intensidad · 2^exposición · área (sin el área si `normalize`). El sol, por el ángulo de su disco. Blender lo escribe con un cuarto de fuerza y medio ángulo: solo en sus archivos se deshace.
192. **El líquido de algo que se mueve se calcula desde dentro** (`fluid/sway.ts`, `ops/slosh.ts`). Con el recipiente quieto, lo que cambia es la gravedad: se inclina, empuja y tira hacia fuera; las paredes se miden una vez. Lo que tuerce de lado un giro se aplica como un giro (Boris): sumado sin más, cada paso regalaría velocidad y el agua saldría disparada. La película queda en el espacio del recipiente, detrás de la del vertido si la había (`Flow.rest`).
193. **La superficie de un líquido sale de cuánta agua hay alrededor de cada celda**, no de la partícula más cercana; y la celda que solo asoma, con su centro en el aire, es aire. Con eso una ola más baja que una celda va a su ritmo (a un 1–5 % de la teoría desde 8 celdas; antes, hasta un 40 %) y no se apaga sola. Lo que se intentó y no: abrir las celdas con el centro dentro del vidrio y contar cuánto cabe en cada una; el agua en reposo se bombeaba. En vez de eso, las gotas que resbalan por fuera de un vaso fino van por su cuenta.
194. **Servir son dos cálculos encadenados, no uno con dos recipientes**: el de la jarra, desde dentro de ella, y el del vaso, desde fuera. Cada gota que se sale de la caja del primero pasa al segundo con su sitio, su velocidad y su hora, y hasta llegar cae sin más; las celdas pueden medir distinto y los litros cuadran. Los pasos de tiempo se reparten iguales hasta cada fotograma: un resto casi nulo hacía que lo que separa el agua apretada, dividido por él, la lanzara a 18 m/s.
195. **Lo que cuelga choca con la piel sin doblar la malla** (`rig/flesh.ts`). A cada hueso se le da, en reposo, el trozo de piel que manda, y es el punto de la coleta el que se lleva a los ejes de ese hueso: un árbol por trozo, hecho una vez. Se mira a lo largo de cada hueso, no solo en su punta, y solo cerca de la piel: así sale por donde ha entrado (mirando más lejos tardaba cinco veces más y podía salir por el otro lado). Lo que ya nace metido en el cuerpo se deja. Los codos y rodillas muy doblados tienen ahí la piel sin suavizar.
196. **Lo que se mueve dentro de un líquido es una pared con velocidad** (`fluid/mover.ts`). Su distancia se mide una vez, en una tabla donde estaba al empezar, y en cada paso se consulta llevando el punto hasta allí. Tapa caras de la rejilla y mete por ellas lo que empuja; una celda con el centro dentro se cierra entera, como en las paredes fijas: con caras a medio abrir el agua hervía. A una chapa más fina que media celda se le cuenta media. El agua no la mueve a ella: no flota.
197. **La arcilla solo guarda los bloques que tocan la superficie** (`clay/mesher.ts`), y una pieza cuenta en un bloque hasta donde llega su fusión más la de las que vienen después. Con la fusión sola salían grietas a escalones en las formas muy mezcladas. Llega a 1000 celdas por lado.
198. **`spot`, la máscara de una mancha** (`tex/*`, CPU y GPU): un punto o un trazo, con radio, borde y espejo. Cruzada con ruido da rojeces y lunares; cruzada consigo misma, arrugas que se afinan en las puntas (`mesh.displace`). Una rampa de color pinta en todas partes, también donde la máscara vale 0.
199. **Una pieza que recorta se lleva también lo que está lejos** (`clay/mesher.ts`): cada bloque descarta las piezas lejanas, y si la lejana es `intersect` ahí no queda nada de lo anterior. La rejilla se encoge a lo que deja. En espejo, ella y su copia son una sola pieza (la unión): una tras otra no dejarían nada.
200. **Las aristas de una malla van en listas de números** (`mesh/edges.ts`), con la cara de un `Map<arista, caras>`: el mismo orden, once veces más rápido de hacer y diez veces menos memoria. Agrupadas por su vértice menor, que es como se recorren.
201. **Lo que sale de la escena se va al desván** (`core/attic.ts`). El historial guardaba cada versión de cada malla con todo lo calculado de ella: 580 bytes por cara y por retoque. Ahora suelta los cálculos (los que se guardan con `derived`), y se rehacen si alguien la mira. Una caché nueva que cuelgue de una malla se pide con `derived`, no con `new WeakMap`: así también se vacía al descansar. Al pasar de `Document.room` se olvidan los pasos más viejos (los puntos de control, no) y `history list` lo dice.
202. **Render: varios caminos salen del mismo punto** (`KEEP` en `gpu/wgsl/path.wgsl`, `splitFor` en `gpu/backend.ts`). Dónde da el rayo y su textura se calculan una vez para cada grupo de 2 a 8 muestras. Casi todo el ruido está en la luz: con 16 puntos por píxel no se nota. Con desenfoque, de 4 en 4 como mucho; con el obturador abierto, de una en una.
203. **Render: una cola de píxeles.** Unos caminos dan dos rebotes y otros, dentro de un helado, doscientos: con un píxel por hilo casi todos esperaban al más lento. El que acaba coge otro. Y la luz que pasea por dentro de un sólido da cuatro pasos seguidos antes de volver a pasar por el código de superficies.
204. **En mallas muy densas las aristas pequeñas se juntan** (`gather` en `tex/edgefield.ts`) para `edges` y `cavity`: un helado de 800 000 triángulos tenía 9 576 por celda, y sumarlas era la mitad del render. Con rincones de un tercio de la anchura, el error medio de la máscara es de 0,0001. Junto con 202 y 203: la foto de la comparativa, de 348-469 s a 83 s, la misma imagen y el mismo ruido.
205. **`render { crop }`**: los rayos se corren hacia el trozo (`camera.crop`), y sale lo mismo que en la imagen entera. La exposición automática y el viñeteo son los de la imagen entera; el resplandor (`bloom`), solo de lo que entra. Pedir `samples` es recibirlas: el tope de tiempo de la calidad ya no corta.
206. **`mesh.deform { kind: "formula" }`**: tres expresiones dicen a dónde va cada punto. Como modificador, la base sigue plana y el dibujo de la textura va con la pieza.
207. **La biblioteca de los guiones** (`do { library }`) vive en la escena: se guarda con el proyecto, se deshace y la tienen los componentes. Se ejecuta delante del guion, que va en un bloque dentro: puede llamar a algo suyo con el mismo nombre. Solo funciones y constantes.
208. **Un trazo de escultura solo mira su rincón** (`zoneOf` en `mesh/sculpt.ts`): mismo resultado hasta el último bit.
209. **Un miembro es una curva con su sección, no una fila de bolas** (`limb` en `clay/sdf.ts`). Lo orgánico hecho con cápsulas sale a bultos: donde dos se funden se hincha (un cuarto de la fusión), y ninguna sabe ser plana por el dorso y llena por la palma. Aquí una curva suave pasa por los
    puntos y en cada uno se dice su medio ancho, lo que sale por delante y por detrás y lo cuadrada que es. Se mide en la sección del punto más cercano (Newton, desde la muestra más próxima). La punta es el final de una elipse que sigue la caída que trae cada lado, no media bola: si no, queda un surco.
210. **Una pieza se funde donde nace, y en el resto no** (`joint`, y `group`). Un dedo se une a la palma con suavidad y no se pega al de al lado, que está a un milímetro: el radio de fusión depende del sitio. Un grupo se funde primero por dentro y cuenta como una sola pieza, también al restar.
211. **La arcilla calcula lo que toca la superficie, y la sigue si se le escapa** (`mesher.ts`, `evalNear`). De cada bloque, los octavos lejos de la piel se quedan con el signo, y la pieza que ahí queda más lejos que su fusión no se mide: la misma malla en un 55 a 75 % del tiempo. Pero la distancia de algunas formas es aproximada (un miembro tan gordo
    como lo que se dobla), así que si un lado calculado no cuadra con el signo del vecino, el vecino se calcula también. Antes, la mitad de los miembros exagerados salían con agujeros.
212. **La uña nace del dedo** (`mesh.nail`, `mesh/nail.ts`). Una lámina puesta encima se nota siempre. Se toca el dorso desde dentro del dedo (por encima puede pasar otro), se saca su curva, y la uña va hundida bajo ella: la piel se afina hasta montar en la raíz, a los lados sube un cuarto de redondo de carne y el borde acaba a la altura de la punta. Solo se mueve la piel a
    la que se llega andando desde la uña: el dedo de al lado puede estar a medio milímetro. El dibujo se lee en la lámina extendida (`pattern`), y así el borde blanco sigue la curva del borde. Todo en metros del mundo; un objeto estirado o con modificadores se rechaza, diciendo cómo arreglarlo.
213. **Un dibujo se alarga hacia cualquier lado** (`noise: { stretch, along }`, CPU y GPU): arrugas que cruzan un dedo, el pulido de una cuchara, arañazos. Es una resta sobre el ruido de siempre: sin `along` sale lo mismo que antes.
214. **En la tarjeta, un producto que ya vale 0 no calcula lo demás** (`gate` en `gpu/encode.ts`); la CPU ya lo hacía. Con quince manchas en una máscara, casi todos los puntos se ahorran catorce ruidos.
215. **Varios relieves, un solo empujón** (`layers` y `where` en `mesh.displace`): se suman y se empuja desde la forma lisa. Uno detrás de otro, el grano empuja las paredes de una grieta unas contra otras y se cruzan: en el helado salían manchas sucias que no eran del material.
216. **`onto` en los guiones** pega puntos a la piel de un objeto: venas y pliegues dichos a ojo quedaban unos dentro y otros fuera. Con `local`, los da donde los lee una máscara: la forma en reposo, sin mover, girar ni posar.
217. **La piel, poco viva** (`skin` en `tex/presets.ts`). En sombra la viveza se dobla: una base que de frente parecía bien salía naranja por detrás. Lo que hace creíble a una mano (medidas, orden, capas con sitio) está en `help { topic: "hands" }`, con un dedo entero que se ejecuta en las pruebas.
218. **Para no medir una pieza hay que saber cuánto puede engañar su distancia** (`low` y `floor` en `clay/sdf.ts`). La de un elipsoide o un miembro planos es aproximada: por el canto crece más despacio de lo que se anda, y por la cara hasta cien veces más deprisa. Cada forma da una medida que nunca es mayor que la suya y que no corre más que uno; con esa se descarta. Y un grupo sabe con cuánto se funde por fuera, porque eso decide qué piezas suyas cuentan. `test/organico` lo compara con la arcilla entera en miles de puntos al azar.
219. **Lo que ya es igual a los dos lados no se duplica al reflejar** (`mirrored`): una pieza en el plano, una de lado a lado (unos hombros), un cuello que mira a un lado siendo redondo. Duplicada, se funde consigo misma y engorda un cuarto de la fusión. Un grupo con alguna de esas se refleja por dentro, no entero.
220. **De un miembro que vuelve sobre sí mismo cuenta la piel más cercana, no el eje más cercano**: se miden todos los tramos que pueden serlo. Y sin `facing`, la sección se orienta en el primer punto y se dobla con la curva; elegirla en cada punto la hacía girar de golpe al pasar de tumbada a de pie.
221. **La muestra del píxel sale de una campana, no de un cuadrado** (`insidePixel` en `render/sampler.ts` y su gemela en `path.wgsl`): un coseno que asoma medio píxel a cada lado. Repartidas por igual, el canto de un brillo que vale cien veces el blanco se veía a escalones: con un 5 % del píxel cubierto ya sale blanco entero. Sigue sin repartir luz a los vecinos.
222. **Secciones con los puntos justos se unen uno a uno** (`loftSections`): si todas traen `segments` puntos, quien las calculó ya sabe cuál va con cuál. Repartirlos otra vez los corría un poco en cada sección, y el canto de una cuchara salía a dientes. De paso va tres veces más rápido.
223. **La uña se estrecha donde la carne baja** (`side` en `mesh/nail.ts`) y su borde sale de los lados en arco. Con el ancho igual hasta la punta asomaba en escalón, y era lo primero que delataba a la mano.
224. **Un vídeo en un material es una foto distinta en cada segundo** (`tex/footage.ts`, `tex/reel.ts`): el documento guarda cómo se llaman los fotogramas, a qué ritmo van
    y desde cuándo (`Photo.video`), y `materialAt` cambia la ruta de la foto. Ni el evaluador, ni los trazadores, ni `look` saben de vídeos, y solo se lee del disco el
    fotograma que se mira; de cada vídeo se recuerdan cuatro, y a la tarjeta sube solo el que cambia. Un MP4 se reparte una vez en `importados/`: así ir a un instante
    cualquiera es abrir un archivo, y el proyecto se abre después sin ffmpeg. El visor y lo que se exporta enseñan el primer fotograma.
225. **Un paño es una red de puntos que se vuelve a repartir** (`cloth.panel`, `mesh/sheet.ts`). Primero se calcula fina, se apoya y se pliega; después se reparte otra vez para que el canto de cada ribete caiga justo en
    una línea de la malla: con el mismo ancho de través, vaya la orilla como vaya. Lo que cuelga sale por donde mira el paño y no por donde mira lo que tiene debajo, y para saber cuánto se echa un rayo hacia fuera: el
    punto más cercano de otra prenda puede ser el revés de esa prenda, y empujaba el fajín hacia dentro hasta reventarlo.
226. **La ropa copia los pesos de la piel** (`rig.bind { like }`, `skinLike`). Deducidos prenda a prenda, dos capas pegadas doblaban distinto y se atravesaban. Lo que lleve un hueso apartado con `without` pasa al que lo sujeta.
227. **Un hueso suelto (`apart`) no es el cuerpo**: no tira de nada que no lo pida, y quien busca la cabeza o los brazos no lo mira. Una coleta larga parecía un brazo, y con ella colgando la cabeza dejaba de ser la punta de nada.
228. **La cabeza es una rejilla echada sobre arcilla** (`head.create`, `mesh/head.ts`): el volumen, en piezas fundidas; la malla, filas y columnas por rayos desde dentro, con líneas que siguen párpados y labios. Así
    cerrar un ojo es volver a echar la rejilla con otras líneas, y el gesto sale exacto en vez de estirado.
229. **El peso de una forma puede depender de otra** (`Morph.with`, `settledOn`): el párpado no pasa de cerrado aunque se sumen parpadeo y sonrisa, a medio camino rodea el ojo, y el de abajo pone solo lo que falte. Se
    resuelve al calcular la malla, no al animar: quien pide un gesto no tiene que saberlo.
230. **El pelo, un cuerpo estriado con hebras por encima** (`hair.create`): solo con hebras harían falta cien veces más caras para tapar lo mismo.
231. **Traer de otro proyecto es copiar sus objetos tal cual** (`object.append`), con su esqueleto y sus materiales. No se renombra nada a escondidas: si choca, lo dice.
232. **En espejo, un canto sigue siendo un canto** (`edgefield.ts`): la copia lleva el dibujo reflejado, y en ese espacio sus caras miran al revés.
233. **La música es texto que se cuenta** (`sound.music`, `src/sound/`): cada compás tiene que cuadrar, y si no, se dice cuál. Se devuelve en qué segundo cae cada uno, para pegar la imagen a ella y no al revés.
234. **Un rodaje no guarda poses pasadas** (`letPosesGo`, `src/core/doc.ts`): las poses de una malla se guardan por si se repiten (diez copias de un personaje, la vista previa que vuelve atrás), pero en un vídeo no vuelven. Al acabar cada fotograma se sueltan las que no se han usado ni en él ni en el anterior. Lo mismo al preparar la película que reproduce el visor (`src/core/film.ts`): sin ello, el hilo se quedaba sin memoria con la escena del corto. Con una protagonista de ropa y pelo, un plano que se iba a 17 GB se queda en unos 11, y otro más ligero, en 7,5.
235. **Los planos sueltos son carpetas de fotogramas** (`file: "planos/01/"`): se ve cada fotograma según sale, no se repite el que ya está y se rehace solo el que se borra. Al montarlos (`video { join }`), uno o dos píxeles de diferencia no son otro tamaño: se repite el canto.
236. **El vaivén mira el punto más cercano, no todos** (`nearestOf`, `src/cloth/collider.ts`; `src/rig/flesh.ts`): para que una coleta no se meta en el cuerpo basta saber por dónde está más cerca la piel. Antes se miraban todos los triángulos a menos de unos centímetros, y con una protagonista de 1,7 millones de caras medio segundo de película costaba 54 s; ahora, 10, y tres segundos, 16. El árbol de cada trozo de piel se hace la primera vez que algo se le acerca. En una malla normal los sitios son los mismos; donde dos telas van pegadas, el vaivén puede caer de otra manera, igual de bien.
237. **La rejilla de los cantos, a la medida de sus aristas** (`src/tex/edgefield.ts`): el desgaste y la suciedad reparten las aristas en celdas. Eran del ancho del desgaste, así que una tabla de metro y medio con un bisel de 4 mm llenaba de 9 a 20 MB de la tarjeta, y un salón entero no cabía. Ahora se empieza por celdas grandes y se parten solo mientras en alguna haya que mirar demasiadas: 0,03 MB, y la cuenta es la misma con cualquier tamaño. Una arista larga y atravesada se recorre a rodajas: la caja entera de un mástil inclinado son millones de celdas que no toca. De paso, junto a una cara grande y plana la curva de un bisel es la tira, no la tapa entera: el canto se marca un poco más y la rejilla no se extiende por la mesa.
238. **Preguntar por un punto de la imagen** (`ask { what: "pixel" }` y `{ what: "seen" }`, `src/query/sight.ts`): de quién es una mancha oscura y qué tiene detrás, y qué sale por una cámara, qué queda tapado y qué fuera. `pixel` lanza un rayo por la misma cámara del render y cuenta también el humo y el suelo de las sombras; `seen` usa el dibujo rápido y va quitando cristal a cristal lo que se ve, para llegar a lo de detrás. Tres agentes habían tenido que averiguarlo pintando cada capa de un color y renderizando.
239. **Fórmulas con nombres y tablas** (`with` en `mesh.deform`): una cuenta se hace una vez por punto y la ven las de después, y una tabla de puntos se usa como función. Siguen siendo datos que lee un intérprete cerrado: no se ejecuta nada. La cuenta va entre 4 y 9 veces más rápida; la operación entera, entre 2 y 5.
240. **Las caras se ponen de acuerdo solas** (`agreeSides`, `src/mesh/sides.ts`): en `mesh.build` y `mesh.repair`, cada trozo sigue a las que son más, y los cerrados miran hacia fuera; un trozo coherente dentro de otro es un hueco y se respeta. Antes `mesh.repair` solo daba la vuelta a la malla entera según su volumen, que con caras mezcladas no dice nada, y la salud no lo veía.
241. **Abrir un proyecto de miles de piezas en el visor**: el color de mientras llega la textura se saca con pocos puntos y sin mirar los cantos si hay más de 300 piezas o 600 000 caras (de 16 s a 2 en los planos del corto); el motor recuerda las texturas de todas (`texObjects` se paraba en 600, y las demás no llegaban nunca); el visor pide de pocas en pocas, con las texturas detrás de las formas y de la película; la lista no dibuja la miniatura de un proyecto de más de 25 MB y suelta las que falten al cerrarse, porque hacían cola delante del que se acababa de pulsar; y mientras se abre se cuentan las piezas.
242. **Buen vecino** (`src/core/manners.ts`): Kulture trabaja con menos prioridad que los programas de quien lo usa. Si el PC está libre tarda lo mismo; si no, espera Kulture y no la persona. `KULTURE_PRIORITY=normal` lo quita, también en la cola de la tarjeta (una máquina que solo hace esto, un rodaje de noche).
243. **Órdenes cortas a la tarjeta, salvo que salgan caras** (`paceFor`, `src/gpu/tracer.ts`): con órdenes de 90 ms la pantalla no se refresca mientras tanto. Ahora van de 12 ms, tres en vuelo, y se espera durmiendo en vez de preguntando (el procesador pasa de un núcleo entero a un tercio). Donde hay caminos muy largos (la luz dentro de la piel, los líquidos) una orden corta se vacía y la tarjeta espera a los últimos: en el plano del personaje costaba 2,5 veces más. Por eso cada render prueba los dos tamaños, una vuelta de cada, y sigue con el corto si no sale más de un 12 % más caro.
244. **Sin lo que no hace falta en el sombreador**: el código de los recortes de foto (`CUTOUT`) solo se compila si alguna superficie lo usa (sin ejecutarse nunca, hacía las sombras tres veces más lentas), y la tarjeta no comprueba cada índice (`disable_robustness`; `KULTURE_GPU_CHECKS=on` lo devuelve). La imagen es la misma, píxel a píxel.
245. **Lo que se deforma va de los huesos a la tarjeta en una pasada** (`src/render/flesh.ts`): sin posar antes la malla ni hacer listas intermedias. Preparar un fotograma con el personaje del corto (cuatro millones de triángulos) pasa de unos 6 s a 0,8–1,4. Lo que alguna vez se dobla tiene su sitio en todos los fotogramas, y lo que aparece a mitad del plano, también (`Stage.cast`, que `scout` apunta mirando los datos, sin posar a nadie): por una chispa de ochenta triángulos se rehacía la escena entera, y pasaba en la mitad de los fotogramas.
246. **Los datos de texturas, una vez por vídeo** (`Keep`, `src/gpu/encode.ts`): las posiciones en reposo, las tablas y los campos de cantos se quedan escritos en la tarjeta y de un fotograma a otro se sube lo que cambia (de 526 MB a 1). Se queda solo lo que ya estaba igual en el fotograma anterior: la malla de un líquido es otra cada vez y se iría acumulando.
247. **Los dedos se cierran donde esté la mano** (`src/ops/grasp.ts`): `hand` admite `{ on }` en `rig.pose` y en `anim.pose`, y usa el mismo cierre que coger algo (`closeOn`). Antes solo se cerraban solos al llevar la mano con `reach` o `anim.carry`, y en una postura hecha a mano había que buscar cada articulación por tanteo.
248. **`glow` es la luz de las capas de un material**, sea de una foto, de un vídeo o pintada: la más fuerte llega al valor pedido y las demás la siguen. `emissiveStrength` es solo la de la base, y al animarla sobre un material con capas que brillan se dice.
249. **Pedir la tarjeta es exigirla** (`render { device: "gpu" }`): sin ella, o si no puede con la escena, error. Seguir con el procesador es decisión de `"auto"`.
250. **Un corro de hilos síncrono para las cuentas largas** (`src/side/pool.ts`; las cuentas, en `kernels.ts`): quien llama reparte puñados y trabaja como uno más, así un guion sigue siendo una línea detrás de otra. Uno por proceso, cuatro hilos contando al que llama (seis en un PC de dieciséis o más), con prioridad baja; arranca solo si hay bastante que hacer, o al pedir una imagen, y se va a los dos minutos y medio de que nadie lo llame. Los hilos son siempre del principal (`hostCrew`): los que llamaba un ayudante se iban con él al descansar, y otro que los estuviera usando se quedaba veinte segundos esperándolos. Da lo mismo, bit a bit, con un hilo que con cuatro. La memoria compartida se presta y se recoge (`scratch`, `room`): V8 no la cuenta, y la que se queda sin dueño se amontona. Lo usan los pesos, el punto más cercano, los paños y la arcilla: el personaje del corto se hace en un 26–30 % del tiempo de antes.
251. **En un canto gana la cara que mira de frente** (`src/query/near.ts`): el punto más cercano de un borde está a la misma distancia de las dos caras, y quedarse con la primera hacía que el resultado dependiera de cómo estuviera hecho el árbol (y metía dientes de sierra en lo que se apoya en una superficie).
252. **`hypot` y `hypot2`** (`src/math/vec.ts`): los mismos bits que `Math.hypot` en la sexta parte de tiempo. Se han cambiado en los bucles calientes, también en la tela, sin mover un pliegue.
253. **Un proyecto grande se guarda a granel** (`io/binary.ts`). Con más de 3 MB de listas, los nombres y los números sueltos van en JSON comprimido y las listas largas, tal como están en la memoria: el plano mayor del corto (3,8 millones de caras) se guardaba en 6 s y se guarda en 0,5; se abría en 2,7 y se abre en 0,4. Lo que se deja comprimir (índices, pesos) se comprime; de los índices va lo que hay de cada uno al siguiente, y las caras se quedan en la décima parte. Las medidas casi nunca se dejan, y van exactas, en 64 bits. El nombre sigue acabando en `.kulture.json`, como los comprimidos de antes: manda lo que hay dentro, y los pequeños siguen siendo un JSON que se puede leer. El archivo empieza con un gzip diminuto que dice `kulture: 3`: un Kulture que no conoce el formato lee solo eso y contesta que es de uno más nuevo. Al abrir no se cree nada: cada trozo se compara con lo que hay en el archivo y con lo que cabe en el PC antes de reservar memoria, y la malla se comprueba igual que siempre.
254. **Sin trabajo, sin memoria** (`side/helpers.ts`, `core/manners.ts`). A los tres cuartos de minuto de no hacer nada queda un solo ayudante, y a los dos y medio se va también (el siguiente arranca en medio segundo); el del render suelta lo calculado y, a los veinte minutos, también se va con la tarjeta: a los cinco si nadie ha pedido un render, y vuelve a prepararla en cuanto alguien trabaje. Un hilo parado limpia sus restos, porque V8 solo lo hace cuando necesita sitio y se quedaba cientos de megas: enseguida si le sobran más de cien, y si no, a los treinta segundos. No antes: una limpieza tira también el código compilado para esas formas de objeto, y con ella en cada pausa una vista de una escena pequeña costaba cuatro veces más justo cuando una IA se para a pensar. Un render acabado se queda con su imagen y suelta los triángulos.
255. **Los triángulos, por esquinas distintas** (`mesh/triangles.ts`). Una esquina es un vértice y hacia dónde mira ahí; en una superficie suave los seis triángulos que rodean un vértice comparten la misma. `TriBuffers` guarda cada una una vez y, de cada triángulo, cuáles son las suyas: 53 bytes por triángulo en vez de 130, con los mismos números. `positions`, `normals` y `triVert`, seguidos como antes, se despliegan al pedirlos y solo se guardan los últimos 160 MB: lo que recorra muchas mallas o mire puntos sueltos de una y otra lee `corner`, `P` y `N`.
256. **Lo calculado, una vez para todos los hilos** (`core/common.ts`). El segundo ayudante tardaba lo mismo que el primero en su primera vista, y guardaba otra copia de todo. Lo que sale de una malla que ya ha cruzado (sus triángulos, sus cantos, su pose de ahora) se queda en memoria compartida con el número de la malla por nombre, y dónde está va con la respuesta, como las fotos. Cuando la malla sale de la escena se suelta en todos. Lo nuevo que cueste y salga de una malla se envuelve con `common(malla, "qué es", () => …)`. Dos ayudantes que empiezan a la vez tampoco lo hacen dos veces: antes de ponerse con algo se coge turno en una tabla que ven todos, quien llega segundo espera, y lo hecho pasa de uno a otro por un canal suyo, sin esperar al hilo principal. Quien ya tiene un turno no espera a nadie, y así no se pueden quedar esperándose. Lo que se prepara sin parar el hilo (`render/ready.ts`, con la cuadrilla: mallas, dibujos de otra forma, cantos, árboles y medias de color) se reparte antes con `splitWork`: cada cosa le toca a uno y al final se espera lo de los demás. Quien arranca tarde se encuentra lo hecho: se lo cuenta el hilo principal, que escucha ese canal y siempre está libre.
257. **Al visor le llegan las formas listas para la tarjeta** (`server/shapes.ts`): esquinas sin repetir, normales en ocho bytes, triángulos ya agrupados por material y su caja, su esfera y su grosor calculados. Son la quinta parte de bytes y el navegador no echa cuentas. Las mallas que se doblan van igual, por esquinas distintas: comparten los triángulos y las UV de la forma que ya se ve, y si un gesto o un corte del desplegado parte una esquina, se dice de cuál sale. Las aristas, las texturas y las pieles las suelta el navegador en cuanto están en la tarjeta o dejan de verse. Las aristas van aparte (`/api/edges`), y solo si se mira la malla. De una escena enorme llega antes la lista de piezas que sus colores (`bare` y `/api/dress`), se piden primero las formas pequeñas, y con cuatro de cada cinco puestas ya se enseña.
258. **Los pasos de la tela, en WebAssembly escrito desde TypeScript** (`src/cloth/steps.ts`, con un ensamblador mínimo en `src/math/wasm.ts`): cuatro números de 32 bits a la vez, sin binarios en el repositorio ni herramientas. Un doblez pasa de 18 ns a 4. Los contactos se buscan un poco más lejos de lo que hace falta y se conservan mientras no se salgan de ahí (`src/cloth/contacts.ts`), en el corro. Las catorce telas de un salón, al 12 % del tiempo de antes. Los pliegues de un guion que se repita son otros (la última cifra cambia, y una tela es caótica); los proyectos guardados llevan su malla hecha y no se tocan. Colorear las ligaduras para repartirlas entre hilos no ganaba nada.
259. **A dónde se apunta la luz directa** (`src/render/aim.ts` y su gemela `gpu/wgsl/emitters.wgsl`): en cada punto se prueban las luces (ocho como mucho en lo que ve la cámara, y menos en los rebotes), el entorno y unos cuantos sitios de lo que brilla, cada uno con lo que daría ahí con ese material, y se echa a suertes entre ellos. Solo el elegido lanza su rayo de sombra, así que no hay más rayos que antes. Hasta ahora se elegía por potencia y distancia, y la mitad se iba en luces que quedan detrás de la superficie.
260. **Lo que brilla es una luz más** (`src/render/glow.ts`): una pantalla, una llama de malla o las ventanas de un puerto solo se encontraban por casualidad, y eran casi todo el ruido de los planos con cristales. La lista va por piezas (una malla o una copia, donde esté ese fotograma) y cada malla lleva su tabla de triángulos, por su número en ella, que no cambia aunque la pieza se mueva o parpadee; en qué puesto los tiene cada trazador va aparte (`seats`), y así hacer la lista no obliga a colocar nada. Al mismo sitio se llega apuntando o rebotando: se reparte con `glowShare`, y para eso las dos maneras calculan la densidad con la misma cuenta (lo que brilla de media la ranura, entre lo que brilla todo). Lo que brilla con dibujo alumbra con su color medio, como ya hacía en los rebotes. No entran en la lista los líquidos que brillan ni lo que alumbra al aire (el humo, la niebla): eso sigue por casualidad.
261. **La guía del filtro ve la gota, no lo de detrás** (`BENT`): si el rayo se ha torcido más de dos grados al cruzar un vidrio macizo, la guía se queda con la normal y la distancia del vidrio. Con la del edificio de detrás, la red tomaba las gotas por ruido y las borraba.
262. **Reducir caras por franjas, y una tela que se posa en rampa** (`src/mesh/reduce.ts` y `contract.ts`; `src/cloth/solver.ts`): una malla grande se reduce por franjas en el corro, y sale igual con un hilo que con cuatro. El acabado que apoya la tela en lo que tiene debajo baja poco a poco en vez de en escalón, que dejaba contornos redondos. Lo desplegado y lo prestado se suelta al descansar (`src/core/rest.ts`): hacer el salón del corto acaba en 0,6 GB y no en 1,3.
263. **Lo caro de cada malla se hace antes de la primera vez, en hilos, y se queda en disco** (`render/ready.ts`, `render/workshop.ts`, `core/made.ts`). El primer fotograma de un plano con un personaje de cuatro millones de triángulos gastaba 17 s en triangular, repartir en árboles y juntar cantos; el resto del plano ya no. Ahora eso se encarga a la cuadrilla antes de montar la escena, de mayor a menor: los hilos cogen solos el siguiente de la lista, porque compilar un sombreador tiene parado al principal segundos enteros. Los árboles y los cantos se guardan en `.kulture/hecho/`, un archivo por cosa con su huella por nombre: lo que lleva dentro y el código que lo hace (con lo que importa), así que tocar `bvh.ts` o `edgefield.ts` invalida solo lo suyo y no hay versión que subir. Tope de 3 GB; se va lo que lleva más tiempo sin usarse. `look` pasa por ahí también, sin árboles y con los cantos de lo que entra en su cámara. Quien no pase por ahí lo hace en el momento, como siempre; los cantos, aun así, salen del disco (`tex/edgekept.ts`).
264. **El sombreador se compila mientras se preparan las mallas**, y uno solo para todo el plano (`Renderer.warm`, `Stage.moving`). Los dos bocetos con los que contesta un vídeo recién empezado esperan a que la escena esté montada (`Shoot.laid`): antes la triangulaban ellos solos. La medida de la exposición y los fotogramas en los que no se mueve nada van por el mismo que los demás. En NVIDIA, DXC no optimiza (`d3d_skip_shader_optimizations`): el controlador lo vuelve a hacer entero. Tarda la mitad y traza igual de rápido (medido en dos escenas; en otras marcas no, y se deja como estaba).
265. **Un gesto se saca de los triángulos sin él** (`mesh/gesture.ts`), número a número igual que rehaciéndolos. Y su árbol es el de la cara sin gesto, salvo que la forma clave lo lleve todo a otro sitio (una salpicadura que nace de un punto): repartida como estaba en el punto, los rayos tardaban un 40 % más (`treeTriangles` en `render/flesh.ts`).
266. **Los vídeos grandes los codifica Windows** (`video/windows.ts`). Media Foundation viene con el sistema: un proceso de PowerShell compila `windows.cs` en medio segundo y recibe NV12 por la entrada estándar. Gasta veinte veces menos que el de aquí y a calidad 87 pesa lo mismo y se parece 5 dB más. Cada grupo lo hace un codificador nuevo con un solo hilo, y van cuatro a la vez: así sale el mismo archivo con los hilos que sean y retomado a medias. No dice los colores en su ficha, y se le ponen (`packets.ts`): sin eso, por debajo de 720 líneas algunos reproductores sacan los rojos anaranjados. Si no arranca, sigue el de aquí con lo que ya se había dado. Si se cae o se calla a mitad (30 s sin contestar cuando se le espera), se arranca otro, y al tercero lo acaba el de aquí en el mismo archivo: sus fichas van con otro número, y el MP4 lleva las dos parejas. Lo abren igual ffmpeg, el navegador y el lector de Windows. `KULTURE_VIDEO=own` obliga a usar el de aquí. Entre versiones de Windows los bytes pueden cambiar.
267. **El montaje no espera a nadie** (`video/montage.ts`, `sound/rehearse.ts`): leer, ajustar, fundir, mirar y pasar a los colores del vídeo lo hace un hilo por fotograma; cada música y cada ruido, otro, y se guardan en `.kulture/hecho/` para el montaje siguiente. En el hilo que manda quedan las letras y el orden. 1224 fotogramas de 1600 × 670 con 59 sonidos, 13 s.
268. **Lo que el visor pide una vez no se queda guardado** (`passing` en `core/common.ts`, `Recent` en `core/attic.ts`, `tex/baker.ts`). Un salón de 1200 piezas pide 765 texturas y no vuelve a por ellas: los cantos de cada pieza, su desplegado y sus normales sumaban más de un giga. Lo que se calcula solo para hornear se suelta al dar la textura por hecha (el visor dice cuál es la última, `&last`); de lo que cuelga de cada malla por si se repite, entre un trabajo y otro se quedan los últimos 40 MB; a los hilos que hornean les llega la misma memoria, no una copia, trabajan siempre en el mismo sitio y a los seis segundos de no hacer nada se van. Y la película mide lo que ocupa cada malla con seiscientos de sus vértices: posarla entera en cada fotograma, solo para encuadrar, eran once segundos.
269. **Con qué se hizo cada malla va apretado** (`core/tight.ts`): un texto y sus puntos en una lista, y se deshace si alguien lo lee, que es casi nunca. Eran cuarenta mil objetos sueltos, y pasarlos de un hilo a otro costaba tanto como leer el archivo. Con eso, y con el documento saliendo por trozos mientras se empaqueta (`ahead` en `mirror.ts`), el plano mayor del corto se abre por la mesa en menos de medio segundo.
270. **`look` se reparte entre los hilos del corro** (`look/raster.ts`, `look/coat.ts`). Primero los vértices a la pantalla y cuánto ocupa cada puñado de 128 triángulos; después, por franjas de la imagen, qué se ve en cada punto, saltándose los puñados que no la tocan o ya tienen algo delante, y de cada puñado los triángulos que no pisan el centro de ningún punto (se apunta una vez, con las franjas que toca cada uno); y al final el color, por parejas de filas, la reducción y el PNG (`look/press.ts`, a trozos que no dependen de cuántos hilos haya). En cada punto pasa lo mismo y en el mismo orden que con un solo hilo, así que la imagen es la misma bit a bit. `coat.ts` no conoce el documento: a cada hilo le llega lo que lleva puesto cada objeto que se ve (`Coat`). Lo que cambie en el color o en qué se ve tiene que seguir saliendo igual lo haga quien lo haga.
271. **Soltar un hilo no puede tirar el programa** (`core/threads.ts`, `core/cradle.ts`, `core/zip.ts`). Node 24 y V8 se caen enteros si un hilo muere a destiempo, se le corte con `terminate()`, con `process.exit()` o porque el programa se acaba. Son tres fallos distintos, medidos por separado:
   - *Justo al empezar a comprimir o a descomprimir* («close before init», una de cada cuatro veces con seis hilos). Hay una compuerta en memoria común a todos los hilos: quien va a empezar con `zlib` entra por ella, y quien va a cortar la cierra y espera a que no quede nadie dentro.
   - *Al acabar de cargarse un módulo con `await` en la raíz* («Check failed: (location_) != nullptr», una de cada diez apuntando a ese momento). Detrás, y de un tirón, se ejecutan todos los que lo esperaban: de `mesh/boolean.ts`, que espera a su WebAssembly, cuelga casi todo el motor. Al acabar su espera llama a `wholeTurn`, que ocupa la compuerta hasta la vuelta siguiente.
   - *Con un envoltorio de C++ muerto y sin destruir* (0xC0000005, una de cada dos mil). Cada hilo trae uno del arranque; si una recogida lo da por muerto y el hilo se desmonta antes de que lo destruya, V8 escribe en un sitio que Node ya soltó. Lo hace una de cada cuatro salidas, y solo se cae si esa página ya no existe. Por eso todos los hilos nacen en `core/cradle.ts`, que recoge a la fuerza antes de cargar nada, y ninguno usa `node:vm`, que fabrica más.

   `dismiss` lo pide antes por las buenas: el hilo acaba lo que tiene en la mano, no empieza nada más y se va; a los dos segundos se le corta. Todo lleva tope: V8 no sabe interrumpir algunos bucles, y una compuerta abandonada se abre sola a los 30 s. Unas pruebas (`test/soltar.test.ts`) vigilan que nadie cree hilos, los corte, use `node:zlib` o `node:vm`, o ponga un `await` en la raíz por su cuenta.
272. **La tarjeta, en su propio proceso** (`gpu/remote.ts`, `native/`). Las tarjetas de ahora traen unidades que solo saben cruzar rayos con triángulos, y WebGPU no llega a ellas; Vulkan, sí. En vez de un
    complemento de Node, es un ejecutable de 4 MB al que se le mandan las órdenes en binario por una tubería, con la misma forma que el dispositivo de WebGPU: el trazador de siempre, el filtro y lo que venga no saben con cuál hablan.
    Si la tarjeta se cae, se cae él: el render empieza otra vez, y a la segunda sigue con Dawn (`webgpu`), que queda de recambio, como en las tarjetas que no trazan rayos. La tubería se abre como un archivo y se escribe de
    una vez: 1,9 GB/s de ida, 3,7 de vuelta y una décima de milésima por pregunta. Va por debajo de los programas del usuario también en la cola de la tarjeta: otro programa que la pida mientras se traza espera menos de una milésima.
273. **Los caminos, por oleadas** (`gpu/waves.ts`, `wgsl/wave.wgsl`). En una tarjeta los hilos van de la mano: en un sombreador que lo hace todo, los que no tienen nada que hacer esperan a los que sí. Aquí un millón de caminos
    está en la memoria de la tarjeta y cada tarea (dónde da el rayo, la textura, la luz, la sombra) la hacen en su sombreador solo los que la necesitan. En cuanto uno acaba, en su puesto empieza la muestra siguiente. Las cuentas son
    las de `path.wgsl`, las mismas del otro: en una escena quieta, casi todos los píxeles salen idénticos (`test/tarjeta.test.ts`).
274. **El movimiento, por instantes** (`gpu/rays.ts`). Las unidades de trazado no saben de cosas que se mueven: lo que cambia con el obturador abierto se pone en el árbol varias veces, una por instante, cada una con su máscara, y
    cada rayo solo ve las del suyo. Hay un instante por muestra, el mismo en toda la imagen; la cámara la mira cada píxel en un momento cualquiera de alrededor. Si algo recorre tantos píxeles que se verían las copias sueltas (un latigazo),
    `gpu/reach.ts` lo nota y los píxeles vecinos se reparten hasta ocho instantes distintos por muestra: sale una estela seguida, algo más despacio.
275. **Con las unidades de trazado, el procesador no coloca nada.** `packScene` ya no hace los triángulos ni el árbol hasta que alguien los lee (`bvh`, `normals`…, que son lecturas perezosas), y la tarjeta no los lee: cada malla sube una vez,
    sin colocar, y allí se posa (`skin.wgsl`), se coloca y se levantan los árboles. De un fotograma a otro viajan las matrices. Tampoco se preparan los árboles de antemano (`Renderer.needsTrees`), y los dos o tres rayos que hacen falta para
    montar la escena (a qué distancia está lo que se enfoca, si algo tapa una llama) se miran sin él (`render/glance.ts`).
276. **Los cantos de una malla densa se suman una vez** (`gpu/wear.ts`, `bake.wgsl`). El desgaste suma las aristas que hay cerca de cada punto, y en un pelo o una borla son seiscientas. Depende solo de la malla en reposo: en esas se
    suma en una rejilla de puntos de cada triángulo, tan fina como pida el ancho del desgaste, y al trazar se mezclan los tres de alrededor. El campo de aristas (cientos de megas) no se queda en la tarjeta. En un mueble harían falta
    demasiados puntos, y sumar allí es barato: sigue haciéndose en cada punto.
277. **Lo que ya se ha hecho con unos datos no se repite** (`core/memo.ts`, `core/redo.ts`, `core/made.ts`; en disco, `.kulture/hecho/`). Hay dos capas. Un guion o un lote entero sobre el mismo documento se pone como quedó, con versiones nuevas y su paso del historial. Y, cuando el guion sí ha cambiado, cada cuenta larga (telas, caídas, arcilla, reducir, pesos, uñas, pelo, paños, dibujos, cabezas) busca si ya se hizo con sus mismos datos. La clave es la huella de todo de lo que sale: los datos bit a bit, con su orden y su tipo, y el código entero del motor, así que no hay versiones que subir. Lo que no se puede escribir así no se recuerda: una función, un objeto de otra clase, un motor cuyo código ha cambiado ya en marcha. Una cuenta nueva se apunta con `memo("nombre", datos, () => …)`, y en `datos` tiene que ir TODO lo que la función mira. Quien lea algo que no está en el documento (un archivo, el reloj, el historial) lo dice con `outside()` (`core/outside.ts`): los archivos se comprueban por fecha y tamaño antes de dar por bueno lo guardado; lo demás no se recuerda. `test/memoria2.test.ts` cambia cada dato en lo más mínimo y compara con lo hecho de cero.
278. **Revelar se reparte por filas** (`render/darkroom.ts`): el resplandor y el paso a la pantalla van en el corro. Las sumas de las estadísticas se guardan por fila y se juntan en orden, así que la imagen y sus números son los mismos con un hilo que con cuatro. A 1600 × 670, de 340 a 125 ms.
279. **Arrancar es sobre todo cargar** (`core/compiled.ts`, `side/early.ts`). El motor son casi seiscientos archivos de TypeScript, y cada hilo los traduce y compila por su cuenta: medio segundo largo cada uno. `kulture serve` usa la caché de compilación de Node, que solo guarda al terminar el programa: por eso cada hilo la guarda a los pocos segundos de su primer trabajo. Pasa de 80 MB, se tira y se vuelve a llenar. Y el primer ayudante sale antes que el motor del hilo principal, para que lo carguen a la vez. De lanzarlo a la primera respuesta, de 2,0 a 1,1 s. Lo que queda es Node buscando los archivos uno a uno. Antes de crearlo se carga `side/pool.ts`: un hilo hereda lo común que haya cuando nace, y sin eso montaba un corro para él solo.
280. **Una prueba que falla no escribe el documento** (`test/asegura.ts`, y todas las pruebas importan de ahí `assert`). `node:assert`, al fallar, escribe los dos valores enteros y calcula lo que cada malla deja para cuando se mire: con un documento dentro pidió 36 GB. Con algo grande, esta dice dónde está la primera diferencia y nada más; `test/asegura.test.ts` no deja importar la otra.
281. **Doblar una malla no guarda las matrices de sus vértices** (`rig/skinning.ts`): eran doce números por vértice, cuatro veces lo que pesa la malla, y se hacían en un hilo. Cada vértice hace la suya y la usa en el momento, entre los hilos del corro, y los que tiran igual que el anterior (una hebilla entera con su hueso) la aprovechan. Salen los mismos bits.
282. **En cada celda del campo de cantos van delante los que salen y detrás, del revés, los que entran** (`tex/edgefield.ts`): cada máscara mira solo los suyos, que son un tercio, y lo deja al llegar al tope. La tarjeta suma los dos a la vez y no mira el orden (`edgeSum` en `texture.wgsl`): `test/tarjeta.test.ts` compara las oleadas, Dawn y el procesador.
283. **Contestar no espera a lo que nadie ha pedido.** El resumen de cada respuesta no dobla ni corta mallas: la forma de un objeto se nombra sin hacerla (`formOf`), la caja de una piel en su pose se mide sin escribirla (`rig/pull.ts`) y, mientras se mira un estado que no cambia, matrices, hijos y cajas se calculan una vez (`gazing`, en `core/doc.ts`; dentro no se puede cambiar nada). Para el visor, los colores de mientras llega una textura van por la vía rápida. Y de un encargo repartido, lo que escriben los hilos va en `room` o en un bloque compartido, nunca en `list`: por debajo de 2 KB no lo es, y lo que hiciera otro hilo se perdería.
284. **Un vídeo se limpia con los fotogramas de alrededor** (`gpu/temporal.ts`, `gpu/wgsl/temporal.wgsl` y `flow.wgsl`; el orden, en `video/strip.ts`). Cada uno se traza con ocho muestras y toma prestadas las de los tres de antes y los tres de después, siguiendo cada punto por donde se ha movido; lo que se ve en un espejo o tras un vidrio se busca donde está de verdad, no donde se toca. A qué distancia está lo dice la mayoría de las muestras (`vote` en `path.wgsl`): con la media, el poco reflejo de un cristal corría medio píxel la pared de detrás y le borraba las juntas. Va antes de la red, que se pasa una sola vez, y después se asienta con los dos limpios de cada lado. Es una ventana y no una acumulación, como en directo: cada fotograma se mueve una sola vez, no se emborrona, y depende solo de sus vecinos, así que se retoma por cualquiera. Reglas que han salido de medir: del otro fotograma se coge el píxel más cercano y nunca se interpola (la red toma las manchas por dibujo y el error se dobla); se suma la luz tal como llegó, sin separarla del color (en las gotas, la media de los cocientes se queda corta); y el objeto de un píxel lo dice una sola muestra, así que donde se mezclan dos cosas que van juntas vale cualquiera, y donde una pasa por delante de la otra (`stir`), ninguna.
285. **Las muestras van en ciclo de siete** (`CYCLE`): cada fotograma sigue la cuenta donde la dejó el anterior, y la ventana es siempre de siete, también en los extremos. A lo quieto le llegan las mismas cincuenta y seis en todos los fotogramas y sale clavado. Con otra semilla en cada uno, bailaba. A 4K la historia de siete no cabe en un búfer (`REACHES`): se juntan dos a cada lado, o uno, con más muestras de cada fotograma.
286. **Cuándo dos fotogramas se pueden juntar** (`alike`): se compara la luz emborronada: de cerca, punto a punto, y de media alrededor, que con menos ruido nota una lámpara que se enciende. Se descuenta lo que se explica por el ruido, que se calcula para cada píxel; con un umbral fijo, o se colaba la luz de tres fotogramas después o no se juntaba nada donde más falta hace. El brillo de una luz en algo curvo no va ni con la superficie ni con lo que hay detrás, y al juntar se estiraba: se nota mirando el punto mismo, o, en el vidrio, por cuánto ha cambiado hacia dónde rebota la mirada (`turned`). En la vuelta de un plato, ese brillo y la silueta no se mueven del cuadro: se toman del mismo píxel (`gone`, `stays`).
287. **Más muestras donde no hay de dónde tomarlas** (`want` en `temporal.wgsl`): lo que se acaba de destapar, una gota, el pelo. Van por tandas, de una a seis, según cuánto baile cada píxel (con el doble de ruido hacen falta cuatro veces más), y entre todas no pasan de siete décimas de lo que ha costado el fotograma, contando los tramos de cada camino y no los segundos: así el reparto es el mismo en cualquier máquina. Repartidas por igual entre los que más bailan, se perdían las gotas más pequeñas de una salpicadura. Cuenta todo lo que se ve bailar, no solo la luz: lo que tapa el canto de algo contra el fondo (una silueta negra es negro contra nada) y la sombra del suelo invisible, cuyo ruido se mide por lo que se aparta un píxel del de al lado.
288. **La película de un vídeo no sale de la tarjeta** (`gpu/develop.ts`): de cien megas por fotograma se traen los cuatro de la imagen, y cuántos píxeles ocupa cada objeto. El revelado de las fotos sigue en `render/post.ts`; una prueba comprueba que los dos dan los mismos colores.
289. **Ese vídeo, por oleadas.** La geometría de cada fotograma se le pide al trazador (`GpuTracer.geometry`): da los sombreadores que saben leerla y sus búferes, y `flow.wgsl` no sabe cuál de los dos ha trazado. Por oleadas, un camino pasa por varias
    tareas, y lo que toca, los votos y los tramos van con él en su puesto (tres casillas más, solo en un vídeo). Las muestras de más van todas de una vez y cada puesto hace las rondas que le tocan (`shift` en `wave.wgsl`): ronda a ronda, casi todo el
    tiempo se iría en esperar a los últimos. Los triángulos llevan el mismo número en todos los fotogramas aunque la escena cambie, así que qué se puede seguir se sabe malla a malla (`lasts` en `mesh.wgsl`): un líquido no, y lo demás sí.
    Antes de empezar se le pregunta a la tarjeta cuánta memoria le queda (`free` en `native/src/card.rs`): a 4K cabía bloque a bloque pero no todo junto, se iba a la del PC y cada fotograma tardaba 26 s.
290. **Ocho muestras por fotograma y no cuatro.** Con cuatro, las chispas de una salpicadura y un chorro fino de agua en un cristal salían algo peor que con las 24 de antes, y en escenas pequeñas (una luz que se enciende, una bola de espejo, una sombra en
    el suelo) bailaba más. Con ocho, y con los cantos, la sombra y los saltos de luz en su sitio (287, 293 y 294), todo lo medido tiembla menos, y con menos error salvo en la bola de espejo. Ser más estricto al juntar no lo arreglaba: cerca del umbral, el sí y el no cambian de un fotograma a otro.
    El que va suelto (la tarjeta no puede recordar los de alrededor, o es la otra cámara de un fundido) se traza con las de una foto (`loneSamples`).
291. **Los árboles se ponen al día y no se rehacen** (`bend` en `gpu/remote.ts`). De un instante a otro del obturador casi nada cambia de sitio: la tarjeta ajusta las cajas del árbol que ya tiene, en una quinta parte del tiempo, y con cada fotograma lo
    levanta de nuevo para que no se estropee. wgpu no lo ofrece: `native/src/orders.rs` lo pide por debajo, en un encargo aparte. Y lo que se deforma se coloca en dos instantes por tanda si pesa mucho (cuatro en un latigazo): en el tajo son 600 MB menos.
292. **La tarjeta no espera al procesador** (`native/src/rounds.rs`, `Strip.ahead`). Montar un fotograma es trabajo de un solo hilo, y mientras duraba la tarjeta estaba parada: un tercio del tiempo en un plano cargado. Ahora las vueltas de cada tanda las da el
    proceso de la tarjeta, que no necesita a Node para saber si quedan caminos, y todo lo que se encarga detrás espera su turno en la tubería. Mientras se traza un fotograma se monta el siguiente (`meanwhile` en `Reel.take`), y mientras se acaba y se revela
    uno se va encargando el que viene. Lo encargado sale en el mismo orden y con las mismas cuentas, así que las imágenes son idénticas. Dejar algo a medias va por la entrada normal del proceso, porque la tubería no se lee durante una tanda.
293. **En un guion, lo que ya no usa nadie se suelta en el momento.** Un guion entero es una sola tarea, y hasta que no acaba no se suelta nada que haya pasado por un `WeakRef` ni lo que espere al reposo (`core/rest.ts`): marcar cincuenta dibujos en una pieza dejaba vivas las cincuenta versiones. Por eso `core/share.ts` no usa `WeakRef`, `mesh.imprint` suelta lo que cuelga de la malla de antes (`forgetSteps`), y lo que se guarda por si acaso lleva topes cortos: los triángulos desplegados (`mesh/triangles.ts`) y lo que espera a escribirse en disco (`core/memo.ts`). La memoria que se prestan los hilos (`side/pool.ts`) no: bajarla de 128 a 48 MB ahorra unos 80 y cuesta un 20–30 % más de procesador, porque ahí están las copias que se vuelven a usar.
294. **De quién es un píxel de una silueta lo dice la suerte** (`rim` en `temporal.wgsl`). Si con eso se decide con quién se junta, unas veces sale más tapado y otras menos, y el canto tiembla. Contra el fondo se junta silueta con silueta y se sigue a lo que está delante, que es lo que se lleva el canto. Solo ahí: entre dos cosas la diferencia está en la luz y ya se nota, y tratarlas igual perdía las gotas más pequeñas.
295. **Un salto de luz es un corte** (`compare` en `temporal.wgsl`, `jumps` en `video/strip.ts`). Al trazar un fotograma se cuenta en cuánta imagen ha cambiado la luz desde el de antes; si es en una cuarta parte, no se junta nada de un lado con lo del otro y las ventanas se corren hacia dentro. Un encendido poco a poco no lo es: lo resuelve `alike`, y al empezar y al acabar se cuela un nivel de 255.
296. **La normal de lo posado sale de la superficie doblada, no del giro de sus huesos** (`rig/slopes.ts`). La tira de tela que queda entre un hueso que se mueve y otro que no se estira y se inclina, y las normales de sus vértices, giradas cada una con su hueso, seguían mirando a donde
    antes: el trazador la veía de canto y salía casi negra. No era cosa del trazador ni solo de esa tira: en una manga con el brazo en alto se apartaban 15° de media de la tela, y en una mano cerrada, 18. Falta contar cuánto cambia cada peso alrededor del vértice (Tarini,
    Panozzo y Sorkine-Hornung, 2014), que no depende de la postura: se calcula una vez por malla, en la cuadrilla (al trazar por hardware, mientras se monta la escena), y cada fotograma son unas multiplicaciones más por vértice. Se queda a 0,65° de media de recalcularlas con la malla ya doblada, que es lo que hace Blender y cuesta recorrer sus
    caras en cada instante. Donde todo gira junto no cambia nada. La misma cuenta está en `rig/skinning.ts`, `render/flesh.ts` y `gpu/wgsl/skin.wgsl`; el visor, que dobla con three.js, sigue con la de antes.
297. **Por fino que sea, un sólido translúcido devuelve el color pedido** (`medium` en `integrator.ts`, `sinkInto` en `path.wgsl`; `render/thin.ts`). El paseo de la luz es exacto, pero la receta que pasa de color a choques (Chiang, Kutz y Burley) es para algo sin fondo: en una bola de 2 mm con
    4 mm de radio de dispersión la luz sale casi sin chocar, y donde se pedía 0,48 de azul volvía 0,94. Se veía gris. Cycles hace lo mismo (0,87). Ahora cada choque absorbe un poco más según lo que mide la pieza de cara a cara (4 · volumen / superficie): la corrección se ajustó al paseo
    exacto en bolas, cilindros y losas, y en colores claros se queda a menos del 3 %, en bolas. Un color oscuro en una losa fina puede quedar hasta un 20 % corto. Lo que está encajado en algo más grueso (un párpado en su cara, una uña en su dedo) toma el grueso de ese otro: por detrás no se escapa la luz. Se sabe con 64 puntos de su superficie, y solo se vuelve a mirar si una se mueve respecto a la otra: en cada fotograma y con todas las mallas, eran 155 ms; así, 10.
298. **Los puntos sueltos se miran de frente a la superficie** (`roundDots` en `tex/noise.ts`, `cells: { mode: "dots" }`). Una bola del patrón cortada por una cara da círculos de cualquier tamaño, y ninguno si la cara cae entre dos capas, que es lo que le pasa a `dots`. Aquí se mide la distancia sin lo que el punto
    sobresale de la cara: todos salen enteros, redondos y del mismo tamaño en una cara plana, inclinada o curva. Donde dos se montarían, el que va después encoge hasta tocar al otro. Cuesta como el doble de una celda normal, y solo a quien lo usa.
299. **Un guion no espera a lo largo hasta que lo mira** (`side/ahead.ts`). Una operación que tarda se encarga entera a otro hilo; en su sitio quedan los objetos con lo que falte pendiente, y leerlo (`o.mesh`, `o.t`) espera. Cada operación dice qué deja pendiente (`OpDef.ahead.leaves`): la forma de su objeto, el sitio de los suyos o un objeto nuevo. No es una promesa que haya que ir pasando: quien no sabe nada de esto lee el campo y ya está, y lo que solo escribe encima no espera. Si algo falla se repite el guion entero de una en una: es la única manera de que el error salga en su línea con lo de entonces, y es raro. **Se declaran solo las que se ha medido que ganan**: `cloth.panel` y `mesh.imprint` no, porque se apoyan en el cuerpo y cada hilo tendría que hacerse otra vez su árbol de búsqueda (un 7 % más lento y un 40 % más de memoria). Al repasar todos los objetos de la escena, antes de leer un campo que pueda estar pendiente y no haga falta, `isPromised(o, campo)`. Y para juntar copias se mira si dos mallas son iguales (`twins`, `core/share.ts`), no si son la misma: eso depende de qué hilo hizo cada una y de lo que se recordara.
300. **Un líquido que revienta en el aire se cuenta, no se simula** (`fluid/weave.ts`). En el aire cada trozo sigue con la velocidad que llevaba, así que dónde está la lámina, cuánto se ha estirado y lo gorda que es son una fórmula del tiempo. Con partículas, 120 ml eran 25.000 bolitas que se deshacían antes de hacer tela; con las bastantes,
    minutos por orden. Lo demás también son fórmulas: un agujero nace donde el grueso baja de lo que aguanta y se abre a √(2σ/ρh) (en la lámina sin estirar, siempre al mismo paso: corre más justo lo que ella se estira); su canto recoge lo que barre; donde se juntan dos queda un hilo, que se estrangula cada nueve radios con el tiempo de Rayleigh y Plateau y se
    recoge en una gota que tiembla a √(8σ/ρr³). Sale cualquier instante exacto, sin guardar ninguno: en el documento va la receta (medio kilobyte), y a cámara lenta es la misma cuenta más despacio.
301. **Los agujeros están en la malla desde el principio, cerrados** (`fluid/cells.ts`). Las caras no cambian nunca: un agujero son filas de vértices en un punto que se separan, un hilo son las mismas filas dadas la vuelta, y lo que une dos gotas ya partidas es una cinta de una micra. Por eso deja estela con el obturador abierto como un personaje, y la tarjeta no rehace su
    árbol. Por dónde se rasga es un Voronoi en el que los que nacen antes se llevan más sitio; el borde de fuera es un agujero más, vuelto del revés, y los dedos salen de sus gotas.
302. **El volumen se cuadra al final, y no se nota.** Las cuentas de cada fase no encajan del todo entre sí; en cada instante, cada gota suelta se ajusta a su líquido y lo que sigue unido engorda o adelgaza lo que falte (en lo que se ha mirado, entre un 6 y un 29 % del grueso). El volumen de una malla que engorda es un polinomio de tercer grado: sale de una sola pasada por las caras. Las dos caras de la tela van partidas
    por la misma diagonal; por diagonales distintas se cruzan donde está doblada, y el vidrio lo enseña.
303. **La forma de un instante se hace cuando alguien la mira** (`formed` en `core/time.ts`). Con el obturador abierto se pregunta por diecisiete momentos dónde está cada cosa y solo por tres cómo es: hacerlas todas costaba tres de cada cuatro segundos del rodaje. Y sus triángulos salen ya hechos de la receta (`adoptTriangles`).
304. **Lo turbio de un líquido es un choque dentro de él** (`murk` en `integrator.ts` y `path.wgsl`). El borde del líquido va metido en la pared de su vaso, y ahí el trazador solo apunta qué hay al otro lado: por eso ni `subsurface` ni `transmission: 0.9` hacían nada, y la cerveza salía color cola. Ahora se apunta también cuántas veces por metro desvía la luz; dentro, el camino choca,
    mira la luz directa ahí mismo y sigue en cualquier dirección. El rayo de sombra pierde lo que se desvía. Quien no es turbio paga una comparación.
    exacto en bolas, cilindros y losas, y en colores claros se queda a menos del 3 %, en bolas. Un color oscuro en una losa fina puede quedar hasta un 20 % corto. Lo que está encajado en algo más grueso (un párpado en su cara, una uña en su dedo) toma el grueso de ese otro: por detrás no se escapa la luz. Se sabe con 64 puntos de su superficie, y solo se vuelve a mirar si una se mueve respecto a la otra: en cada fotograma y con todas las mallas, eran 155 ms; así, medio.
305. **Un cojín tiene cuerpo, no solo aire** (`cloth/body.ts`). Un saco con presión y nada más no guarda la forma: apoyado de canto se doblaba por donde quería y acababa como un pañuelo. Al asentarse, el relleno tira de cada punto hacia la forma con la que se cosió, girada como mejor case
    con la de ahora (Müller y otros, 2005): puede volcarse, vencerse un poco y arrugarse por abajo, según `fill`, pero sigue siendo un cojín. Se agarra más que la tela sola, porque se amolda; con el rozamiento de un paño resbalaba del respaldo. Y si nace metido en algo, antes se saca entero por el
    camino más corto, de un tirón o en dos (`cloth/free.ts`): si no, cada punto salía por la cara que tuviera más cerca, unos por delante y otros por detrás, y cruzaba el sofá.
306. **`object.join` une lo que se ve.** El molde escondido de un reparto o la herramienta de un corte aparecían de golpe dentro del resultado. Ahora no entran: se quedan como estaban y se dice. Si el escondido es el primero, da su nombre al resultado, que para eso es el primero, pero su
    forma no entra; el sitio del que cuelga y cómo se mueve salen del primero que se veía. Si están todos ocultos se unen y siguen ocultos.
307. **Los vértices de un mechón dependen de sus tramos, y los tramos se pueden pedir** (`segments` en `hair.create`). Por defecto salen de su largo, así que dos mechones por caminos distintos no casaban y no había forma clave entre ellos. Dos pelos con los mismos tramos, mechones, hebras y semilla
    llevan las mismas caras en el mismo orden, también si uno cuelga y el otro vuela.
308. **Los dos agujeros de un hilo llegan a él a la vez** (`joined` en `fluid/weave.ts`). Con cada uno a su paso, el primero se paraba en el hilo a esperar al otro, y quedaban paños con un canto recto. Ahora cada punto del hilo tiene su hora, a medio camino, y los dos acaban en ella: salen al paso que les toca y aceleran o
    frenan lo justo (`opened`). Uno que llega cerca de otro que no se ha abierto lo abre, y al que no tiene nadie enfrente se le deja seguir, redondo, metiéndose en lo de al lado (`drift`). Y en la tela lisa la normal es la de la lámina, que se sabe: sacarla de las caras dejaba un pliegue por cada esquina de la red.
309. **Lo que toca el suelo frena, se tiende y no se agujerea.** Cada punto sabe cuándo llega (`lands`): desde ahí resbala un poco y se queda, y su base va dos o tres milímetros metida en lo que tiene debajo (`dip`). No es por la forma: la leche se ve blanca porque la luz pasea dentro y vuelve, y en una película de tres décimas con las dos caras
    pegadas a la mesa se iba por abajo y parecía cristal. El volumen se cuadra con lo que se ve, no con la malla entera. Si se mira por debajo una mesa sin grueso, se ve asomar.
310. **Un globo recién roto es una bola** (`Core` en `fluid/splash.ts`). Las láminas están ya dentro de ella, y la bola les va dejando su agua mientras asoman; la superficie se riza como la deja la goma al retirarse. Vale también para lo que sale lanzado. El líquido que suman es siempre el mismo.
311. **Un líquido hecho de trozos que se solapan se ve como uno solo** (`folds` y `merged`). Al entrar en agua desde la misma agua no se desvía nada: solo se cuenta, para saber cuál es el último borde. Es solo para lo de `fluid.splash`: en un zumo ya montado a base de hilos encimados, contar bien los solapes lo hace más turbio de lo que se
    había dado por bueno (25 niveles más claro en el tajo del corto).
312. **Lo turbio da varios choques en la misma ronda** (`bump` en `path.wgsl`). Cada choque era una ronda entera de rayos con su sombra, y un zumo da decenas. La luz directa se mira en el primero, siempre, y en los demás una de cada dos, de cada tres… hasta una de cada doce (`often`), que vale por todas; los otros se dan seguidos donde se busca
    el siguiente punto, como el paseo de los sólidos. El recorte contra los puntos blancos va antes de multiplicar: al revés quitaba hasta un 0,75 % de luz.
313. **Los pesos que nadie va a mirar no se calculan** (`bindMesh` en `ops/rig.ts`, `neverPulls` en `rig/bind.ts`). En un guion, los de `rig.bind` con `only` quedan pendientes con su receta: casi siempre el paso siguiente cambia los huesos, y hay que hacerlos otra vez. Lo mismo su recuento (`influence`), que se cuenta al leerlo. Sin `only` se calculan en el acto, porque de ahí sale el aviso de los huesos que no llevan nada. Y buscar los dedos de una mano no despierta los de una bota: por su receta se sabe que no puede llevarla.
314. **Los rayos y el alisado de los pesos, en WebAssembly** (`query/wide.ts`, `rig/ease.ts`). El árbol va con los nodos de cuatro en cuatro y las cajas de dos en dos; las cuentas son las de siempre, de 64 bits y en el mismo orden, así que sale lo mismo hasta el último bit. Cada rayo empieza por donde quedó tapado ese hueso desde el vértice de al lado. Los dos usan la misma memoria, primero uno y luego el otro, y los hilos la ven sin copiarla. `blender` (`rig/pulls.ts`) es la misma mezcla en TypeScript: hace falta para los dudosos y sirve de patrón en las pruebas.
315. **Un miembro de arcilla se mide por las muestras que pueden ganar** (`narrow` en `clay/sdf.ts`). En cada rincón se quitan de la lista las que tienen al lado otra más cerca se mire desde donde se mire: de 31 por medida se pasa a 11. Lo que cambia la diferencia entre dos distancias al andar tiene un tope, el ángulo con que se ven los dos puntos. Se deja un 30 % de margen, y si aun así se pregunta desde fuera y no gana ninguna, se miran todas.
316. **Quien solo toca un trozo, que mire ese trozo.** Un paño que cuelga busca la piel hasta donde puede tocarla (`reach` en `query/near.ts`); un dibujo copia tal cual las caras que no pisa (`keepFace`); una uña prepara solo la carne que hay a cuatro centímetros y, si algo de lo que toca cae más lejos, la entera. Hacia dónde miran las esquinas de una malla se calcula una vez y se guarda para las tres últimas (`cornersIn`): el dibujo siguiente, su redondeo y sus triángulos piden lo mismo.
317. **Probado y dejado fuera:** adelantar los dibujos, el pelo y los paños del personaje (con el PC cargado, `fajin` tarda más; ver la 296), y empezar cada punto de arcilla por la pieza más cercana para no medir las que tapa (quita un 9 % de las medidas y complica la cuenta).
318. **Una pieza del compilador de Node, apagada** (`core/maglev.ts`). V8 13.6 (Node 24): Maglev se ahorra los objetos que cree que nadie más ve y, con la función a medio correr, a veces deja a dos hechos por la misma línea con la caja de un número con decimales en común: escribir en el segundo cambia el primero. Así salió una lámina de `fluid.splash` con el líquido de la siguiente, y un dedo con la medida de otro. Puede pasar en cualquier función, así que no se rodea donde se vio: `--no-maglev-escape-analysis`, para el programa entero y sus hilos, lo primero de todo. Medido: 23 de 120 veces sin ella, forzándolo; 0 de 124 con ella; y el salón tarda lo mismo. Al cambiar de versión de Node, probar si ya no hace falta.
319. **La lente que dobla las rectas va en el rayo, no en la imagen** (`bend` en `core/eye.ts`; `unbentBy` y `bentBy` en `scene.wgsl`). Una cámara de acción ve 100° con las esquinas curvadas. Deformar después una imagen recta pide trazar un 40 % más de píxeles, que se tiran, y emborrona. Aquí cada rayo sale ya doblado (seis pasos de Newton, solo si hay `bend`) y, al juntar los fotogramas de un vídeo, los puntos se buscan con la misma lente. Son los dos primeros números de cualquier calibración, con el radio en focales: vale lo que dé OpenCV. `look` enseña la lente perfecta.
320. **Las nubes altas son una carta, no un ruido por rayo** (`render/cirrus.ts`). Un cirro es un haz de fibras de hielo que el viento lleva juntas: se dibujan una a una, como pelos (miles, en unas décimas de segundo), en una carta de 8192 × 2048 con lo que
    tapa cada trozo de cielo. Al mirar se lee un número y se mezclan dos cielos que ya están hechos: el limpio y el que se vería con el hielo cerrado, con el aire de delante, el sol a 9 km y la luz del cielo que lo rodea. Un ruido evaluado en cada rayo da nubes de
    humo, no fibras, y cuesta en cada fotograma. La luz que dan sale de la imagen de siempre (256 × 128), que las lleva difusas: así se sortea igual de bien y lo que se ve (`envSeen`) puede ser fino. El filtro polarizador usa la misma puerta: cambia lo que se ve y no lo que ilumina.
321. **El aire hasta lo lejos es una fórmula, no un medio** (`render/aerial.ts`, `scene.aerial`). `scene.fog` sortea choques: da haces de luz y sombras en el aire, y ruido. Para una montaña a diez kilómetros no hace falta: con una densidad que cae con la altura, lo que deja pasar un tramo
    tiene primitiva, y el color del aire es el del propio cielo: el del horizonte hacia el que se mira si le da el sol, y el de todo el cielo por debajo de la altura que esté a la sombra. Se aplica solo a lo que ve la cámara (y sus espejos), en cada tramo: una cuenta por rayo, sin azar.
322. **`faded` quita color a lo oscuro después de la curva**, no antes: la saturación de siempre actúa sobre la luz y lo hace por igual en todo. Medido en un vídeo de montaña: con la saturación sola, o las sombras salían azul eléctrico o la nieve al sol gris.
323. **La exposición que cambia es de la cámara, no de la escena** (`CameraDef.exposure`): una compensación en pasos que se suma a la de la escena, también a la automática, y se anima como la focal. La del vídeo se mide una vez por plano y sigue fija, así que nada late;
    lo que se mueve es lo que se pide. Llega al revelado con la cámara empaquetada (`PackedCamera.ev`), después de juntar los fotogramas vecinos: por eso no la toma por un salto de luz.
324. **Un suelo de cerca, a parches** (`mesh/ground.ts`, `mesh.ground`): cada lado de un parche decide cuántos tramos lleva por lo que mide sobre la superficie y lo lejos que está del camino, y los dos vecinos leen el mismo lado: casa sin rendijas y una pared lleva sus triángulos. Todo sale de (x, y), así que se reparte entre hilos sin orden. `fray` mueve los contornos del mapa pero no la ladera (si no, en una cuesta salen bultos), y depende solo de la planta: con la altura en el dibujo, las paredes se pliegan. `crisp` es un filtro de choque sobre lo que ya pasa de 30 grados. Los caminos de `detail` solo cambian el tamaño pedido en cada sitio (`G`); `near` sigue midiendo hasta `path` (`D`), para que afinar una senda no la llene de terrones. Los mapas de `finer` se suman a la muestra cúbica, así que la malla, las cuestas y los cantos los ven como propios; bajo ellos `fray` se apaga, porque lo dibujado encima tiene que caer justo.
325. **Las marcas van por triángulo, tres valores de 10 bits** (`markCorners`, `tex/eval.ts`, `texture.wgsl`): la tarjeta ya sabe lo que pesa cada esquina (`BARY`). Antes era un plano de cuatro reales por triángulo: cuatro veces más memoria, y con mapas de kilómetros perdía precisión. `object.duplicate` y `object.scatter` las copian.
326. **`object.scatter` en mallas enormes**: si la máscara pide poco sitio, al azar no se da con él; una segunda pasada elige los triángulos por lo que pide la máscara en su centro. Con `join`, una sola malla: cuatro mil objetos sueltos costaban siete segundos por fotograma.
327. **Un terreno se dibuja con sus crestas y se calcula punto a punto** (`mesh.terrain`; `mesh/crag.ts`, `mesh/terrain.ts`). Las laderas caen de las crestas, los barrancos son ondas que siguen la pendiente y cada octava corre
    por donde ha dejado la ladera la anterior: se ramifican como los del agua sin simularla. Al no mirar ningún punto a sus vecinos no hay rejilla intermedia, la resolución es la que se pida en cada sitio y el corro se reparte
    la cuenta (un millón y medio de triángulos, alrededor de un segundo). La malla es un árbol de losetas que se parten hasta que sus cuadros se ven del tamaño pedido desde `near`; dos vecinas se llevan como mucho una división y la fina se salta
    uno de cada dos puntos del borde común: sin rendijas. Lo tapado va más basto, pero está: da sombra.
328. **Las crestas pasan por donde se dice, con todo puesto.** El ruido, la roca y la nieve suben y bajan una cumbre decenas de metros, y con una silueta copiada de una foto eso se ve. `pinned` calcula la superficie terminada en los puntos dados y corrige
    las crestas hasta que coincide. No puede con un punto que quede por debajo de la ladera de otra cresta: se avisa, y se arregla con `slope` mayor y `spread` menor en la que lo tapa.
    `foot` es la otra mitad: la pendiente en la que acaba la ladera al tenderse. Sin él tiende a llana, y una cresta lejana y alta tapa con su falda lo que haya a su pie.
329. **La nieve es otra superficie, no un color.** Hay nieve donde la suya queda por encima de la roca: por eso llena huecos y repisas y los riscos asoman. Lo irregular (`patch`) decide dónde la hay, no cómo es; cuando también le daba forma salía a bultos, como nata.
    Con `strokes` se pone o se quita a mano, por la dirección en que se ve desde `near`: sirve para copiar una foto sin saber a qué distancia está cada mancha.
    `vein` cambia las manchas por hebras: las líneas donde un ruido cruza el cero son finas, largas y se juntan unas con otras, como la nieve en las repisas de una pared.
330. **Marcas: un número por vértice con nombre** (`marks` en el objeto, `{ mark }` en las máscaras). Las lleva el objeto, como las UV y el patrón, y valen mientras la malla conserve su lista de caras; si cambia, se pierden y el material avisa al asignarlo. Al evaluador le llega un plano por triángulo
    (16 bytes): vale igual en la tarjeta, en la CPU y al hornear, sin pedir baricéntricas a nadie. `object.join` las junta por nombre (`joinedMarks`), en el orden de los vértices, y avisa si los modificadores de una pieza le cambian los vértices que las llevan.
331. **El relieve de una capa va en proporción a su dibujo.** El tope de 5 cm evitaba el despiste de dar milímetros en metros, pero en una montaña no llegaba a nada: ahora es la cuarta parte del `size` mayor de la máscara, y 5 cm si no hay.
332. **Un valle a la sombra no acaba en una raya.** La primera cuenta de `scene.aerial` partía el rayo donde empezaba el sol, y al mirar en horizontal se veía el corte en las montañas, a la altura de los ojos. Ahora al aire le va dando el sol poco a poco (`shade: [a, b]`,
    una exponencial, que multiplicada por la de la densidad sigue teniendo primitiva) y el rayo se mira en dos trozos, porque lo de cerca tapa a lo de lejos: contra la suma metro a metro se aparta menos de un 8 %. Los jirones (`banks`) son campanas de Gauss: por una recta
    dan la función de error. Tapan también el cielo de detrás (`skyFrom`), o se les vería el borde en la línea de las cumbres.
333. **Un sonido se moldea con `band` y `level`, no haciendo otro ruido.** Un viento de verdad son graves que empujan y agudos que entran con cada racha, cada franja a su aire. Con el mismo `gale` repetido por franjas y un volumen a mano para cada una se casa con cualquier viento medido (décimas de decibelio por franja).
    La franja se filtra sobre el sonido ya hecho y, en lo que se repite, con el filtro en marcha desde el final de la vuelta: sin eso, cada vuelta empezaba con un golpe. El volumen se aplica después de mezclar las veces que suena, con la misma curva que `sound.duck`.
334. **Lo que brilla menos que el cielo no es una lámpara** (`glowOf` en `render/glow.ts`, `faint`). A lo que brilla se le apunta para que lo que alumbra no salga con puntos, pero una tela con una pizca de luz propia (el relleno de un personaje) metía un
    millón de triángulos en la lista y cada fotograma costaba un 40 % más, sin quitar ruido: el cielo, que es más fuerte, está por todas partes. Si lo más brillante de un objeto no llega a la media del cielo, no va a la lista; quien lo encuentra cuenta su luz entera. A oscuras, o en un cuarto sin cielo, todo sigue yendo.
335. **Una animación no para lo que no toca** (`anim.play` en `ops/motion.ts`). Animar la exposición de una cámara que andaba la dejaba quieta: la nueva, que empezaba donde la vieja, la relevaba entera. Ahora solo la releva si mueve todo lo que la otra movía; si no, suenan las dos.
336. **El viento que se ve se suma al revelar, no se traza** (`scene.drift`, `render/drift.ts`). La nieve que corre a ras de suelo tapa de dos a cuatro niveles de 255 y ninguna hebra dura en su sitio más de uno o dos fotogramas: el limpiador de los vídeos, que junta
    siete, la borraría, y con pocas muestras sería ruido. Es una cuenta por píxel con la distancia de lo que se ve: en las fotos la hace el revelado, vengan del procesador o de la tarjeta, y en los vídeos `drift.wgsl`, con el fotograma ya limpio; por eso no sale en espejos. Las hebras son un ruido estirado a lo
    largo del viento que viaja con él y cambia por el camino, a rachas también de ruido: con manchas sueltas que nacen y mueren se les veía la forma.
337. **La capa corre por una rejilla del suelo visto desde arriba, no por la superficie de cada píxel** (`render/driftbed.ts`). Pegada a lo que se ve, la nieve se metía en los hoyos, subía por el brazo de quien mira y desaparecía al llegar a un canto. La rejilla (224 casillas por el lado largo, una vez por escena)
    guarda por qué altura va la capa, que pasa por encima de los hoyos y al acabarse el suelo sigue recta cayendo un poco; cuánta queda desde que se separó; y a qué altura empieza a darle el sol, llevando cada altura en la dirección de la sombra. Los pasos del rayo no pasan de unas decenas de centímetros
    aunque el suelo quede lejos, o se saltaban el canto.
338. **La nieve no sopla, cruje; y nada cruje suelto** (`sound/snow.ts`). La primera pisada era ruido filtrado, distinto en cada oído, y sonaba a sintetizador. La segunda, roturas sueltas de una milésima, calcada en números a una grabada: en limpio se oían «pecas», como una interferencia, porque en la grabación iban metidas en el rumor
    del viento. Lo que hay ahora: el pie baja, la nieve cede a tirones y cada tirón son una quincena de roturas en dos milésimas, que se tapan unas a otras; al apretarse cruje algo más agudo; debajo, el peso (100–250 Hz) y la nieve que se comprime (300–500); y al parar, granos cada vez más pequeños y más juntos. Casi parado ya no da tirones.
    `covered` es el seguro: nada pasa de 8,5 dB sobre lo que suena a ±15 ms. **Un sonido se juzga en limpio, no solo en la mezcla.** `outdoors` es el mismo aire para pisadas, piolet y tela: tres rebotes y una cola corta, siempre los mismos, y así están en el mismo sitio.
339. **`pan` retrasa, no solo reparte.** A un lado, el oído de lejos lo oye hasta 0,3 ms después, más flojo y con bastantes menos agudos. Repartir el volumen sin más pone el sonido dentro de la cabeza; y retrasarlo sin quitar agudos, al juntar los dos canales en un móvil, se come una franja. `at` es otra cosa: un sitio de la escena, que se
    mueve con la cámara; los dos a la vez no tienen sentido y se avisa.
340. **La nieve fina enseña la roca y la honda la tapa** (`level` en `mesh/crag.ts`). Con un solo `level`, o las repisas salían como nata o los neveros copiaban los bloques de debajo. Ahora `level` manda en la fina, y de 7 a 14 m de hondo la nieve queda lisa
    diga lo que diga. Las hebras (`vein`) van además más aplastadas: largas a lo ancho y finas a lo alto, como las repisas que las sujetan.
341. **Con `facet: 1`, la roca son bloques y nada más.** Decía ser «en vez de bultos», pero los dos bultos mayores se quedaban, y de cerca una pared parecía barro. Un risco creíble: `facet: 1`, bultos anchos (`size` grande) y poco hondos, y las costillas, con `gullies` estrechos.
342. **Una cresta sobre un suelo inclinado necesita un `foot` mayor que el suelo.** Si acaba más tendida que él, no se queda en cresta: levanta una falda que lo sepulta cuesta abajo entero. No se avisa: a veces es lo que se quiere.
343. **Una tela en marcha se guarda entera, no en formas clave** (`core/take.ts`, `Morphs.take`). Las formas clave (`soft/film.ts`) valen para un mantel que cae: unas docenas de posturas lo resumen. Una manga que se arruga al clavar un piolet no: con 64 formas los filos se quedan en ondas. Va cada vértice en cada fotograma, en enteros de 16 bits (6 bytes; 90.000 vértices y 80 fotogramas, 43 MB) y en línea recta entre dos. Cuelga de `morphs`, con `now` diciendo por qué fotograma va, y así entra sin nada nuevo por donde ya pasan los gestos: el trazador, su árbol, el limpiador temporal, el obturador. El visor la pasa como la película de un líquido. En un GLB va quieta, como al empezar.
344. **Contra lo que se mueve, el plano de cada contacto viaja** (`movingCollider`, `drift`, `ClothJob.moving`). Chocar cada fotograma con el cuerpo ya movido le daba a la tela en un paso la velocidad de doce, y salía disparada. Cada contacto sabe de qué triángulo es y cuánto se mueve ese punto hasta el fotograma siguiente; su plano avanza un doceavo en cada paso, y el roce es con lo que se mueve. El árbol es el mismo, con las cajas al día: así el triángulo 7 es siempre el 7.
345. **Lo que sostiene a una prenda es su forro** (`hold`). Una chaqueta suelta sobre un brazo cuelga como un trapo: la de verdad lleva forro, relleno y costuras. Es un muelle por vértice hacia donde lo llevan los huesos, en oscilaciones por segundo, que es lo que se ve al soltarla. Donde los huesos la aplastan contra sí misma (la cara de dentro de un codo) se apaga: ahí la postura de los huesos se cruza, y lo que se quiere es que se amontone.
346. **Cada hilo mide lo más largo de dos posturas** (`cut`, `ClothJob.reach`). Con el patrón de brazo estirado, el codo doblado estira lo de fuera un 7 % y lo alisa todo; con el del codo doblado, por dentro no queda tela que arrugar. Lo largo de cada arista en las dos, y lo que sobra en cada sitio sale solo.
347. **Los pliegues de siempre se recuerdan en el doblez, no en la forma** (`keep`): lo que se curva cada pareja de triángulos al empezar es lo que quiere curvarse después, hacia donde mire en ese momento. No pesa a quien no lo usa: un vector a cero en la lista de dobleces.
348. **La tela apunta dónde se dobla** (marcas `filo` y `hondo`): lo que se aparta de ella misma alisada a ocho triángulos, de media en toda la toma. `edges` y `cavity` miden ángulos y en una tela fina lo daban todo o nada; esto da el lomo gastado y el hondo sucio, que es lo que hace que un pliegue parezca viejo.
349. **Lo cosido va con el triángulo que tiene debajo** (`cloth.attach`): su sitio en él y lo que se separa por la normal ya suavizada, en cada fotograma. Un pespunte de medio milímetro no cabe en la malla ni en una textura guiada por vértices, y como geometría se dobla con la costura. Las piezas de menos de 2 cm (`rigid`) van enteras con el triángulo de debajo de su centro: doblada punto a punto, una puntada sobre un pliegue se estiraba en un rayón.
350. **Una luz puede tener tope** (`reach`; `left` en `render/lights.ts`, `leftOf` en `lights.wgsl`). Llenar de luz un brazo en primera persona aclaraba la nieve de detrás un 40 %, y al apagarla se veía. Las de verdad no paran en seco, pero en cine se recortan con banderas: aquí se apaga con (1 − (d/tope)⁴)², que a media distancia deja el 88 % y en el tope, nada. Va en el hueco del semiángulo del sol, que las demás no usaban.
351. **El ruido más fino que un píxel no se calcula** (`fbm` y `ridged` en `tex/noise.ts` y `texture.wgsl`, `fine`). Cada octava a partir de la segunda se funde en su media cuando su dibujo es más fino que lo que se ve, como ya hacía la hoja entera con la primera.
    Costaba lo mismo que las demás y solo ponía grano que baila de un fotograma a otro. Y en un `and` va delante lo barato (`costOf` en `tex/ir.ts`): si una marca ya da cero, el ruido de al lado no se mira, se escriba en el orden que se escriba. Una nieve de veinticinco capas, un 25 % menos de tiempo de textura; la imagen, igual (45 dB).
352. **Una luz puede ser solo para algunos** (`only` en `light.create`; `picky` y `chosen`). Un relleno para un brazo aclaraba la nieve de alrededor, y con tope (`reach`) también, si está cerca. Los objetos de la lista llevan una marca y las luces otra: al apuntar no se las tiene en
    cuenta desde los demás, ni se ven en su reflejo, así que no hace falta más que un bit por camino. Por eso solo cabe una lista: dos luces con listas distintas se rechazan.
353. **Los negros se levantan sumando luz antes de la curva** (`lift` en `scene.set`), después de la exposición y de los retoques de color: es la que se esparce dentro de un objetivo, y no tiene color. Bajar el contraste también los sube, pero apaga las luces; con `lift` el contraste puede subir y las dos puntas
    casan a la vez. Medido contra un vídeo entero, por tramos de luz: con contraste, calidez y saturación solos quedaban a 6 niveles de 255; con `lift`, a 3.
354. **Quitar viveza puede respetar los colores puros** (`vivid` en `scene.set`): `saturation` acerca cada color a su gris por igual, y a una tela naranja al sol eso le mete azul y la deja asalmonada. Con `vivid` la rebaja se perdona según lo puro que sea el color (cuánta luz queda en el canal que menos,
    del 15 % para abajo), así que la nieve, la piel y la roca no cambian. Medido en una manga contra un vídeo: naranja 120 67 42; con saturación sola, 118 72 52; con `vivid: 0.3`, 124 69 41.
355. **Un filo no se suaviza, por mucho que se pida `smooth: 180`** (`FOLD` y `smoothShare` en `mesh/mesh.ts`). Una mantequilla derretida que se acababa en nada sobre el pan salía con el borde negro: en el filo, la media de la cara de arriba y la de abajo mira de lado o hacia abajo, contra el pan, y ahí
    no llega luz. No era la luz de dentro (sin ella el negro crecía) ni el material. Ahora una cara cuenta entera en la esquina de otra hasta 100° entre lo que miran, y de ahí a 130° cada vez menos: con un corte brusco, dos bordes casi iguales salían uno redondo y otro no. De 1.259 píxeles negros a 4; en
    las demás escenas cambia menos del 1 % de la superficie, menos las hojas muy finas y las puntas. Un tubo de tres lados (120°) se ve ahora como lo que es, un prisma; de cuatro en adelante, igual que antes.
356. **`serve` arranca en el puerto de `KULTURE_PORT`**, como las demás órdenes; antes solo miraba `--port`, y quien lo llamaba así acababa con un segundo servidor en el 7717.
357. **Dibujar es otro camino, no un ajuste del trazador** (`render { drawn: true }`; `src/draw/`, `gpu/wgsl/draw.wgsl`). El aspecto de anime no sale de la luz: son manchas planas, un corte limpio y tinta. Se dibuja sobre una rejilla de 4 × 4 puntos por píxel, por franjas, en cuatro pasadas: `paint` (un rayo
    por punto y otro hacia el sol; el tono sale de comparar, no de sumar), `mend` (los puntos que se cuelan por un vértice), `ink` y `settle`. La tinta sale de mirar alrededor: donde cambia la pieza o la región, o la superficie salta, y tan gruesa como sea el salto, así que se afina sola hasta acabar en punta; por fuera de la pieza
    entera y por dentro algo menos, y más del lado de la sombra. El color sale exacto (medias precisiones, sin curva). Un material dice su sombra y su tinta (`drawn`), y lo que no diga sale de su color. Comparte con el trazador la escena empaquetada, las texturas, el árbol y `strike.wgsl`, que era un trozo de `path.wgsl`. Sin tarjeta no hay
    dibujo, y se dice. Una imagen de 1000 × 1250, 0,1 s de tarjeta.
358. **La tinta son trazos, no un filtro.** Mirar alrededor de cada punto (357) daba líneas que temblaban, se cortaban y engordaban donde se juntaban dos. Ahora cada borde deja una marca con lo que pide su salto (`edge`), con la distancia real entre las dos superficies y no la que se ve en escorzo; `calm`
    quita las sueltas y la promedia con las vecinas del mismo dueño, `plant` la afina donde lo de delante se estrecha (la punta de un mechón acaba en punta, no en bola) y `reach` la reparte: a cada punto llega la que más lo cubre, a saltos cada vez más cortos, así que una línea gorda cuesta casi lo mismo que una fina. Con la misma
    fuerza, la línea sale más fina y más limpia que antes: una de 1,7 de la vieja es una de 1,05. Lo pintado sobre una pieza (una pestaña, el trazo de la nariz) no es un borde si al otro lado sigue la misma piel a la misma altura, por mucho que de cerca se le vea el canto. Y una rendija de un punto, con la misma superficie a los dos lados, es la junta de dos
    triángulos que cae a lo largo de una fila: se tapa (`mend`).
359. **Un vídeo dibujado va a doses** (`render { drawn: true, video }`, `drawn.hold`). Lo que da el ritmo del anime no es que falten fotogramas: es que el personaje se dibuja 12 veces por segundo mientras la cámara y el decorado van a 24. Lo que actúa (lo que lleva huesos o gestos, y lo que cuelga de ello) se queda en su último
    dibujo, contado desde el corte, y lo demás sigue. No pasa por el acumulador ni por el filtro: cada fotograma es un dibujo entero, sin ruido. Lo que no se mueve no se vuelve a preparar (el mismo escenario del vídeo realista, `Stage`), y cada fotograma sale idéntico a su imagen suelta. El vigilante compara cada dibujo con los otros dibujos de su toma, no con los repetidos: si no, a doses todo son «saltos».
360. **Un gesto que la malla mueve por su cuenta manda sobre el de la clave de postura.** `anim.key` guarda con la pose los pesos de todas las mallas del esqueleto, y al sonar los ponía encima de lo que dijera `anim.keys` o `anim.tween` de la malla: el pelo dejaba de moverse con el viento en cuanto el cuerpo tenía una animación, y nadie lo
    decía. Ahora de cada forma manda la pista propia de la malla, si la tiene, y las demás siguen con la postura.
361. **El acabado de un dibujo se hace por capas, no sobre la imagen plana** (`drawn: { finish }`; `src/draw/finish.ts`, `lab.ts`, `gpu/wgsl/finish.wgsl`). Es la composición de un anime, la mitad de su aspecto: bruma, sombra sobre el personaje, desenfoque, degradado, luz que se derrama, resplandor, difusión, etalonado,
    aberración, viñeta y grano, en ese orden. Con una sola distancia por píxel, el borde de un personaje mezcla su color con el del cielo y al desenfocar el fondo sale un halo; por eso `peel` (en `draw.wgsl`) deja de cada píxel **dos superficies**: la de delante, con lo que tapa, y a qué distancia está lo que asoma. La tinta
    cuenta a la distancia de quien la lleva, no de lo que pisa. Con eso lo enfocado, lo de detrás y lo de delante son tres capas con sus bordes limpios. Lo que una tapa de otra se rellena bajando y subiendo por una pirámide antes de desenfocar. El círculo es de lente (`blur · |1 − foco/distancia|`), en luz lineal y con su
    borde: una ventana encendida es un disco y conserva su luz. En un píxel con dos cosas de detrás manda el círculo de la más cercana; con la media, el borde de una azotea casi enfocada se corría por el cielo. Hasta 12 píxeles de radio se hace entero y de ahí en adelante a mitad o a cuarta parte. Lo que se multiplica, se
    suma en pantalla o se tiñe va en color como se ve, que es como lo hace un estudio; el resplandor y el desenfoque, en luz. El degradado va antes que la luz, para que no apague lo que alumbra; y lo que emite no lo apaga nadie. El color que se pasa de blanco guarda su tono en vez de recortarse por canales. `focus` y `light.from`
    admiten el nombre de un objeto, y así siguen a la cámara. Todo sale igual en un trozo que en la imagen entera (se dibuja de más alrededor), y con todo a cero no se pasa por aquí: la imagen es la de antes, byte a byte. 1920 × 1080 con todo encendido, de 11 a 23 ms; 3840 × 2160, de 45 a 118.

362. **Quien rehace caras y sabe de cuál sale cada una pasa por `carried` o `softened`** (`mesh/soft.ts`). Sin eso, lo que un corte anterior dejó redondo volvía a verse a facetas en cuanto otra orden tocaba la malla.

363. **`combine` (`mesh/graft.ts`) es la entrada a las booleanas**: solo mira por donde se cruzan las piezas, y el resto pasa tal cual. `booleanMeshes` queda para lo pequeño, lo que va a ras y como red si la rápida no cierra.

364. **Una superficie que está dos veces se quita; no se disimula** (`mesh/double.ts`). Lo hundido a ras de otra cara se resta con `peel`, y lo que casa sin estar cosido se cose con `stitch`. Dos piezas apoyadas una en otra no cuentan, pero el hueco de una pieza y su tapa de fuera sí: se distinguen en que el
    hueco ocupa volumen negativo (`hollows`, en `tangle.ts`). `mesh.repair` lo mira antes de orientar nada, porque el hueco vuelto hacia fuera sería otra pieza maciza.

365. **Una tapa de varios contornos es una corona** (`mesh/rings.ts`). Al cortar o tapar algo hueco cada borde se tapaba por su cuenta, y quedaba un disco encima de otro. Ahora se mira cuál rodea a cuál y se rellena lo de en medio. `slicePlane` recibe a quien tapa (`capped`) en vez de importarlo: así `edit.ts` no depende de las siluetas.

366. **Una selección es estricta** (`mesh/forms.ts`): una clave que no se entiende es un error, no una cara de menos. Lo que atraviesa se avisa y no se prohíbe, y lo que por tamaño no se ha mirado se dice en `unchecked`.

367. **Triangular una cara cuenta con el redondeo** (`triangulateFace`). Un punto en mitad de un lado recto (la barra de una H contra su pata) caía dentro o fuera de la oreja según cómo estuviera girada la cara, y un rótulo grabado que giraba salía a medio rellenar en uno de cada cinco fotogramas. La holgura va con el tamaño de la cara, y si ninguna oreja está limpia
    vale la primera que solo tenga puntos en el borde.

368. **`placesAt(state, t)` dice dónde está y cuánto vale cada cosa sin rehacer mallas de componentes ni cortes**: es para preguntar. Si algo se mueve colgado de una pieza de un componente, va por el camino entero. `partOf` deja fuera lo que no tenga que ver con lo que se pregunta, también en escenas pequeñas si llevan un componente animado, y mientras dura
    una revisión entera (`holding`) se guardan todas las piezas rehechas.

369. **`shapedBy(o)` (`core/live.ts`) es todo aquello de lo que sale la forma de algo.** Quien pregunte de quién depende una malla usa esa, y no una lista suya.

370. **Lo que sale de otro valor no se anima**: se anima el valor, y lo otro se calcula (el sitio de un grabado, la curva que copia un modificador). Un componente dentro de otro, si se animan los dos, se rehace después del de fuera: lo suyo es solo lo que él anima, y lo demás viene como se lo haya dado el de fuera.

371. **Una clave en medio parte el tramo, no lo remuestrea** (`core/cut.ts`). Un ritmo se queda con su trozo a cada lado y una curva con sus mandos. Lo que vale en cada sitio sale siempre de la curva original. Un giro sobre varios ejes que pasa sin pararse no se puede partir justo: se escribe con la velocidad de cada clave, que con 7 a 15 claves se aparta menos de una décima de
    milímetro en una caja de un metro (antes, 127 claves y 177 mm). Añadir después una clave a una curva así no le quita las velocidades a las demás.

372. **El error que se pide al simplificar es el del objeto entero.** El sitio, el giro y el tamaño se apartan a la vez y se suman en el mismo punto: se mide en las esquinas de la pieza, desde el punto sobre el que gira, y a cada curva le toca una parte.

373. **Que una animación se repita no quiere decir que acabe como empieza.** Suavizar solo da la vuelta si las dos puntas casan (`closes`); si no, se quedan donde estaban.

374. **Un sitio con claves enteras y otras de un solo eje pasa a llevar cada eje por su cuenta** (`byAxis`). Antes la de un eje tapaba a las enteras todo el rato.

375. **A cámara lenta la escena dura más.** Lo que acaba en el segundo 2 con `time / 2` acaba en el 4, y con eso cuentan el vídeo, el GLB y `ask motion` (`clocked`, en `motion.ts`). Si la cuenta mira otra cosa que el reloj, o da vueltas, se queda como está.

376. **Máscaras y mallas partidas se guardan aparte de cuánto mandan**: animar la fuerza de un modificador no vuelve a leerlas.

377. **Lo que cuelga de algo se mueve en el espacio de ese algo como estaba** (`hang` y `keepingKids` reciben `from`). Al cambiar los ejes de una pieza, el camino de sus hijos se traducía desde los ejes nuevos y acababa girado.

378. **Un espejo importado lleva siempre juntos su giro y su tamaño.** Un archivo puede escribir el mismo espejo como −x, −z o los tres, cada uno con su giro, y aquí va siempre en x. Si el archivo solo animaba el giro, se le ponía encima del tamaño equivocado y la pieza salía del revés en cuanto sonaba.

379. **Lo que no se pide no se paga.** Los pases (`PASSES`), quién ve a quién (`PICKY`) y repartir muestras (`adapts`) son variantes del sombreador o sitio de más en la película, y sus archivos se cargan al pedirlos. Una foto corriente sale idéntica a la de antes y en el mismo tiempo.

380. **Un trozo de una imagen es la imagen**: un recorte (`crop`) y cada pieza de una enorme reciben las mismas muestras, la misma trama, el mismo degradado y la misma viñeta que en la entera (`spot`, `seatOf`).

381. **La película va como si todos los puntos llevaran las mismas muestras.** Al que acaba antes se le estira lo sumado, y así lo que viene detrás (red, revelado, pases) no sabe nada de ello.

382. **Lo que recoge sombras lleva dos cuentas por el mismo camino**: con todo puesto, y solo con lo que las recoge. El cociente multiplica la foto. Al dar con algo que solo está en una, el camino sigue por una de las dos a suertes y cuenta doble. Lo que se ve del fondo por un vidrio va en cuatro números por punto detrás de la película (`Film.seen`), solo si algo lo pide.

383. **El suelo invisible está en todas las capas, pero la cámara solo lo ve en la suya** (`floor: "elsewhere"`): los reflejos y el rebote salen iguales que en la imagen entera. Las capas se juntan «encima» y no sumando, para que sirvan en cualquier programa. Las luces de una pasada se limpian cada una por su lado y luego se reparten la imagen limpia: así siguen sumándola justa.

384. **Los formatos de imagen están escritos aquí**: ProRes, WebP, DWA, JPEG 2000, DPX, Cineon, BC6H y BC7, sin bibliotecas ni descargas. AVIF y HEIC se piden a Windows.

385. **Un movimiento de `anim.act` es una función del tiempo que da una postura** (cadera, tronco, pies y manos), y `filmed` la pasa a claves con los pies clavados. Lo que avanza el cuerpo entero va aparte, en `moves`. En qué postura se quedó alguien se sabe por el nombre de su animación (`postureAt`).

386. **Los dedos se emparejan por cómo está hecha la mano** (`pairs`, en `retarget.ts`): el pulgar con el pulgar y los demás por orden, contando desde la punta, porque hay manos que llevan además el hueso de dentro de la palma.

387. **Un texto sale de `mesh/scripts.ts` como se dibuja.** El árabe y el hebreo van de derecha a izquierda, en árabe cada letra toma la forma que le toca según sus vecinas, y los números siguen al derecho. Lo que no trae la fuente pedida se busca en las demás del equipo (chino, japonés, coreano, símbolos). Las escrituras de la India, el tibetano, el birmano y el jemer
    juntan y recolocan letras de una manera que no se hace: se avisa.

388. **De un archivo estropeado se aprovecha lo que se entiende, y se dice qué falta.** Un trazado de SVG a medias se dibuja hasta donde llega, como en un navegador, y no tumba el resto. `mesh.repair { all }` de un modelo sano contesta `healthy` y deja seguir al lote: es lo primero que se le hace a lo que viene de fuera.
389. **Lo que no se va a notar se dice al pedirlo.** La primera IA ajena que usó Kulture puso gotas en un vaso y una ventana en la pared, no vio nada y las quitó: la máscara tapaba un 0,6 % y la luz era la quinta parte de la que ya había. `unseenLayers` (`tex/prepare.ts`) mira con 1.500 puntos la capa que se acaba de tocar, salvo si su máscara pide los cantos o los huecos, que hay que calcular; `castOf` (`ops/scene.ts`) compara lo que pone un dibujo de luz con lo que ya llega a esa superficie, sin contar lo que se tapa.
390. **Con cáusticas, para saber si un punto está limpio se mira también más lejos** (`wide`, `FAR` y `REACH` en `render/clean.ts`, y su gemelo). Su luz llega a chispazos: un trozo al que aún no le ha tocado ninguno sale oscuro y quieto, parecía acabado, y quedaban gusanos oscuros. Se miran 9 × 9 puntos separados de cuatro en cuatro, y la primera vez con 128 muestras en vez de 32. Contra 4.000 muestras, el error baja de 1,9 a 0,5 niveles de 255 y la imagen entera tarda lo mismo.
391. **En un líquido de color la luz roja llega más lejos que la azul** (`LIQUIDS` en `ops/fluid.ts`). Con lo que anda por la leche, el borde de arriba de un zumo o un café con leche salía blanco.
392. **Las gotas son agua, no un relieve** (`fluid.dew`, `ops/dew.ts`): casquetes metidos un poco en lo que mojan y con la etiqueta de líquido, así que no queda aire debajo. Primero las grandes, sin pisarse; en un recipiente, solo por fuera y hasta un dedo por encima de lo que contiene.
393. **La ayuda dice entre qué valores va cada número** (`rangeOf` en `core/schema.ts`), y sale del mismo sitio que lo comprueba. En una malla con piezas que se cruzan, `ok` sigue siendo false (no vale para imprimir) y `looks` dice que en la imagen da igual.
394. **La luz se guarda en las piezas con el mismo trazador que hace las fotos** (`render { bake }`, `render/lightmap.ts`). No hay otro cálculo: cambia de dónde sale el rayo. Cada píxel mira desde encima al punto de la superficie que le toca (`texels` en la cámara, `F_TEXELS` en la tarjeta) y ese punto cuenta como blanco y mate, así que lo que sale es la luz que llega, sin el color del material. Usa el despliegue de las texturas (`atlasOf`), y con él el UV que sale en un FBX o un GLB. Cada pieza cae entera en un trozo de 1024: ni el filtro de ruido ni el trazado ven costuras.
395. **La esfera entera es otra manera de lanzar el mismo rayo** (`round`, `F_ROUND`). `tanX` y `tanY` dicen qué parte de ella es el trozo, así que las imágenes enormes se parten igual que siempre.
396. **En un FBX, el sitio de cada imagen se declara** (`sockets` en `io/fbx-out.ts`). La biblioteca de Autodesk no hace caso de una imagen conectada a un ajuste que no existe: en Unity el modelo llegaba en blanco. Comprobado con Unity 6000.7: tamaño, jerarquía, copias, animación y materiales.
397. **El despliegue parte lo que dejaría su caja casi vacía** (`split` en `tex/atlas.ts`). Un aro de latón o un cable largo caían en una sola carta y aprovechaban un 1 % de la imagen: salían borrosos. Ahora se cortan por la mitad mientras se gane sitio, y las cartas se encajan sobre el perfil de las que ya están (`snug`) en vez de por filas. En lo rugoso manda hacia dónde mira la zona y no cada carita, así que hay menos cartas y más grandes; como ahí una zona puede quedar encima de otra a casi la misma altura, se pinta cada carta y la cara que pise a otra se va a una suya. En una roca de 110.000 caras, del 16 al 73 % aprovechado.
398. **El tamaño de la imagen se puede decir pieza a pieza** (`textureSize: { … }`), y una mata de hierba no se queda con la hoja de luz (`SPARSE` en `render/lightmap.ts`): toda bordes, pedía ella sola más que la ciudad entera.
399. **Un archivo de solo sonido dura hasta que acaba de sonar** (`soundsUntil` en `sound/track.ts`): antes, sin nada que se moviera, se cortaba en el primer segundo.
400. **Ninguna gota va más deprisa de lo que puede** (`roof` en `fluid/solver.ts`). Exprimida entre dos piezas que se cierran (las palas de una noria), una partícula salía a cientos de metros por segundo, el paso se hacía diminuto y al final se paraba todo. El tope sale de la física: con lo que llega, más lo que se gana cayendo toda la caja. Con `swift`, cada fotograma dice además a qué velocidad va cada una: un juego mueve así el agua entre dos fotogramas sin que vaya a saltos.
401. **El humo y el fuego se simulan en la tarjeta, y la orden espera** (`volume.simulate`, `src/gas/`, `gpu/gas.ts`, `gas.wgsl`). El aire va en una rejilla: se lleva a sí mismo, sube donde está caliente, se hincha donde arde y se corrige por pisos para no
    comprimirse. Una orden es síncrona, así que lo hace un hilo con su propia tarjeta (`gas/simulate.ts`) y quien la pide se queda parado: la siguiente ya puede mirar lo que ha salido. Medido con la misma hoguera (80 × 80 × 128 celdas), 46 ms por fotograma; Blender 5.2, unos 790.
402. **Una pared es una cara cerrada, no una celda llena** (`gas/solids.ts`). Se lanzan rayos por los centros de las celdas en los tres ejes: entre dos centros con una superficie por medio no pasa nada, por fina que sea. Lo que se mueve lleva su velocidad en esas mismas caras, y así empuja.
403. **Lo que entra de fuera es aire quieto.** Si entrara con la prisa que ya lleva el borde de la caja, cada vez entraría más deprisa y aplastaría la llama contra el suelo.
404. **Todo se simula del mismo tamaño** (`gas/looks.ts`). Cada aspecto está afinado en una maqueta; al pedirlo de otra medida se cambian los metros y, por la raíz, los segundos: lo grande se mueve despacio y lo pequeño, deprisa, como de verdad.
405. **La película guarda solo el trozo de caja que ocupa** (`gas/film.ts`), comprimido y sin lo que no se ve, y se abren los dos fotogramas entre los que cae cada instante. Cuenta como una lista más del documento. Nadie puede pasarla a letras para compararla (`toldVolume`): eso tardaba nueve segundos por foto.
406. **Lo simulado brilla por su calor, no por lo denso que es** (`gas/glow.ts`, `hazeFire`): cada calor tiene su color, y la luz se suma a lo largo del rayo en vez de sortear un punto, así que sale sin grano. Alumbra con luces repartidas (`soft`): cada vez salen de un punto distinto de una bola del ancho de la llama. Con puntos fijos, dentro de su propio humo se veían chispas y en el suelo, una sombra por cada uno, a escalones.
407. **La hoja de fotogramas es un vídeo que acaba en una imagen** (`video/sheet.ts`): sirve para cualquier cosa que se mueva, con la misma luz que un render. Con `of` encuadra solo eso, sin perspectiva, y dice los metros de cada cuadro y dónde pisa, que es lo que hace falta para ponerla en un juego.
408. **Las UV de una malla hecha por filas pueden seguir sus filas** (`mesh.build { uv }`): una imagen corre por el tubo, el aro o la hélice. La última cara llega a 1 en vez de volver a 0; en una punta, cada cara usa el medio de su trozo.
409. **`look` deja ver a través de lo claro** (`look/clear.ts`). Se pinta lo opaco y, encima, cada pieza clara sola, de lejos a cerca y lo de dentro antes que lo de fuera (el vino, y luego la copa), teñida según lo gruesa que es. Lo que hay detrás de un vidrio cuenta como visto: antes, a quien preguntaba qué se ve, el vino de una copa
    no le salía. Solo se paga si en la vista hay algo claro; en un bote con etiqueta, la etiqueta sigue tapando.
410. **El laboratorio trabaja sobre una imagen hecha, y no vuelve a trazar** (`src/lab/`, `render { finish }`): una lista de pasos en orden, cada uno un verbo con sus ajustes. Lo de luz va antes de la curva y lo de pantalla, después; la curva se pone sola en medio. La tabla de pasos (`steps.ts`) es también la ayuda.
411. **Las medidas del laboratorio son de una imagen de 1080 de alto**: el mismo acabado se ve igual en la prueba pequeña y en la grande.
412. **En un vídeo, el acabado va fotograma a fotograma y debajo de los rótulos** (`lab/reel.ts`). Se prueba antes en un cuadro diminuto, para que un paso mal escrito se sepa sin rodar nada. Ahí la imagen llega ya como se ve en pantalla: el resplandor sale de lo claro y no de lo que se pasa de blanco, y no se sabe la distancia ni el objeto de cada punto.
413. **El detalle de una escultura pasa a una malla ligera con rayos** (`tex/capture.ts`, `io { action: "capture" }`). De cada punto de la imagen de la ligera sale un rayo por donde ella mira, de fuera hacia dentro, y vale lo que mire hacia fuera y quede más cerca de su superficie: así un labio no recibe lo del diente de detrás. Se copian color, normal en el marco de la ligera (el de glTF, con el lado cambiado donde las UV van reflejadas), brillo, metal y luz propia, y lo hundido se oscurece (`shade`). La ligera se queda vestida con ellas. Es lo que lleva a un juego una figura de medio millón de caras en quince mil.
414. **Un trozo de `uv.unwrap` no puede pisarse a sí mismo.** Estirarse poco no basta: una rampa de caracol se tumba perfecta y da dos vueltas sobre el mismo sitio; en una cara con párpados y labios pasaba en el 5 al 9 % de la imagen. Al acabar cada trozo se recorre de cara en cara desde la más alejada de lo que choca, y lo que caería encima de algo ya puesto va aparte. Con `stretch: 0`, que promete no partir, no se mira.
415. **Los pesos se corrigen por zonas, encima de lo automático** (`rig/zones.ts`, `rig.weights`). Lo automático mira cercanía, y hay cosas que la forma no dice: que media cara es mandíbula, que un diente no se dobla. La zona se pierde andando por la superficie y no en línea recta: un labio está a dos milímetros del otro y no deben enterarse. Una fila de huesos cambia de uno a otro en el plano de cada articulación, que es la mitad del codo. El resultado es un vínculo `own`: se guarda, se copia con `like` y no se recalcula.
416. **El barro avisa de un camino tembloroso** (`shaky`, en `clay/sdf.ts`). Con los puntos mucho más juntos que el grosor, una vuelta de una décima dobla más cerrado que el grueso y por dentro sale una grieta que solo se ve de cerca. Se avisa con el número del punto; no se alisa solo, porque cambiaría la forma pedida.
417. **De la escultura al juego, una orden** (`io { action: "capture", faces }`, con `mesh.proxy` por debajo). La ligera se saca de las finas ya juntas, sin sus regiones ni materiales: van en las imágenes, y sus límites no dejarían quitar caras. Se busca hasta el doble de lo que más se ha apartado al aligerar, medido y no supuesto. Una bota de 420.000 triángulos y quince piezas queda en 4.000 en nueve segundos.
418. **Una imagen pegada sigue a la superficie; con `straight`, no** (`material.decal`). Una etiqueta quiere lo primero. Una cara pintada sobre una foto de frente, lo segundo: se echa como un proyector, con su centro en el punto pedido y no en el que toca, y llega hasta lo más hondo que haya dentro del recuadro.
419. **Lo que vuela a miles se cuenta, no se graba** (`src/motes/`). De cada partícula quedan cuándo nace, lo que dura y sus vuelos: de dónde sale, a qué velocidad, y uno más por cada bote o al posarse. En el aire frenan en proporción a lo que corren, y eso tiene fórmula, así que dónde está en cualquier instante sale de una cuenta: vale igual a cámara lenta y con el obturador abierto, y cien mil ocupan unos megas. Los remolinos son ondas que empujan de lado según el sitio: las que están cerca se mueven a la vez, como en el aire. Contra qué chocan se mira una vez, al dar la orden.
420. **Hay un hueco por cada partícula que llega a haber a la vez**, y cuando una muere otra lo ocupa: las caras son siempre las mismas, y todo lo que sabía de mallas que cambian de forma (obturador, vídeo, visor) sirve sin tocarlo. Un hueco vacío se cierra en un punto. Mientras el obturador está abierto cada uno se queda con la partícula que tiene a mitad (`heldAs` en `core/time.ts`): si pasara de una a otra, sus triángulos irían del suelo al cielo. Las que brillan llevan una copia por tono, y se ve la que toca: así se enfrían sin rehacer materiales.
421. **Las partículas son una clase propia** (`kind: "particles"`), aunque lleven malla. Hay cuarenta sitios que preguntan si algo es una malla para chocar con ello, apoyarse, encuadrarlo, revisarlo o exportarlo, y en todos la respuesta es no. Los pocos que dibujan preguntan `meshed`.
422. **El árbol de lo que va suelto se rehace en cada tanda, no se pone al día** (`loose` en `gpu/rays.ts`). Con una malla entera que se dobla las dos cosas cuestan lo mismo; con cuatro mil copos, la tarjeta recorría el puesto al día hasta doscientas veces más despacio: 6,5 s una foto que tarda 1,1, y es la misma imagen.
423. **Donde no hay nada, el suelo invisible sigue** (`denoise-io.wgsl`). La red que quita el ruido de sus sombras pintaba una raya de puntos en el horizonte, donde acaba el suelo en la guía, a partir de 64 muestras. Se sabía de las mesas que recogen sombras, y ahora es una regla sola.
424. **Al desplegar, la cuenta se descompone una vez** (`src/math/sparse.ts`). Tumbar un trozo son dos sistemas de ecuaciones con una por vértice: uno conserva los ángulos y el otro iguala los tamaños, doce veces con la misma matriz. A tanteo (gradientes conjugados) eran cientos de pasadas en cada una. Con Cholesky, numerando antes las dos mitades del trozo y al final la línea que las separa, cada vuelta sale de dos pasadas: 20.000 caras, de 2,2 s a 0,4, con el mismo resultado hasta la cuarta cifra. Si la matriz no se deja, se vuelve al tanteo.
425. **Un golpe sale de cómo es la cosa, no de una lista de tonos** (`sound/matter.ts`, `touch.ts`, `basics.ts`). Eran cuatro o cinco tonos puros que se apagan, distintos según el material, y todo sonaba a tarro: el oído de abajo se lo dice a 18 de los 36 golpes, pasos y roturas de antes, y a 1 de los 51 de ahora (una chapita suelta, que canta de verdad). Ahora cada cosa tiene materia, forma y medidas, y de ahí salen sus modos (placas, barras, cascos, aros, bloques: de decenas a 420), lo que tarda en irse cada uno (lo que se come la materia, lo que se lleva el aire, la mano que la agarra) y lo que dura el contacto, que es lo que decide si se mueve lo agudo.
    De una chapa, el golpe solo nota el trozo al que le da tiempo a llegar la onda (`struckWeight`): con la chapa entera sonaba a cemento. Y al final, una inclinación hacia lo grave, que es como miden las grabaciones de golpes y de pasos.
426. **Cualquier sonido, por capas y con palabras corrientes** (`sound.design`, `sound/design.ts`). { hit: "sword", with: "shield", loose: 0.5 } lo entiende quien no sabe de sonido, y una capa de tone, flow o throat llega a donde no hay cosas de verdad. Se afina capa a capa (`change`), sin volver a escribirlo. Con `gain: 0`, todas salen igual de fuertes (`EVEN`): sin eso, una tecla salía 30 dB por debajo del carro, y nadie lo acierta sin oírlo. Un sonido sin ningún rebote suena a ordenador: por eso hay sitio aunque no se diga (`field`).
    De comparar con 39 grabaciones de cine (CC0) salió lo que faltaba: cada cosa tiene siempre las mismas notas y unas mandan sobre otras; lo que cae viene a rachas; una explosión es un cuerpo de 100 a 500 Hz que aguanta, no un golpe de 40; una bisagra es casi una nota que resbala (`creak`); la energía son notas que se mueven juntas, no viento; y lo fuerte es más brillante.
    Lo que dura sonaba robótico, fuera lo que fuera, y no era el sonido: era el sitio, que devolvía una copia limpia a 4 milésimas (un tubo). El suelo de verdad la devuelve hecha migas (`placedIn`). También lo hacían las cosas que chocaban siempre contra la misma losa.
    Lo juzgó una persona de oído en tres vueltas: valen los golpes, las armas, las explosiones, los portales y lo de juego; las gargantas y lo que son muchas piezas siguen flojas. Por eso una grabación puede ser una capa más (`file`).
427. **Quien hace el sonido no lo oye, así que se le cuenta** (`sound/ear.ts`, `ask { what: "sound", id }`, `look { sound }`). Se parte en las franjas del oído, se pesa cada altura como la pesa una persona y se mira cuánto ponen las cinco notas que más se oyen y si se quedan: con más de la mitad, y graves, «suena a tarro», y se dice cómo arreglarlo (una espada de verdad también son tres notas, pero a 4000 Hz). Está calibrado con los efectos de un juego entero, de los que quien los oyó dijo que la mayoría sonaba a tarro, y con unas cuarenta grabaciones de fuera, que no lo hacen salvo las campanillas y los martillazos. Es una cuenta: el visto bueno lo da quien escucha.
428. **Pintar es otra manera de poner el mismo punto** (`drawn: { paint }`, `wgsl/painted.wgsl`). La sombra cae de verdad y se tiñe del cielo, el filo entre luz y sombra se enciende, los huecos se oscurecen, lo lejano se hunde en el azul del horizonte, el agua refleja y deja ver, una hoja con el sol detrás se aclara. Escribe en la misma rejilla que el dibujo de siempre, así que la tinta, el acabado, los trozos grandes y el vídeo valen sin tocarlos.
    El cielo cubre pero no es de nadie: si fuera un objeto, la línea de contorno saldría alrededor de las nubes.
429. **El cielo se pinta una vez, en una lámina entera alrededor** (`draw/sky.ts`, `wgsl/sky.wgsl`). Las nubes son racimos de bolas con bultos, seguidas por un rayo, con cuatro tonos: tardan segundos, pero en un plano no cambian. Lo que se mira y lo que refleja el agua leen la misma lámina. Una nube hecha de bolas grandes se ve una masa; con coles encima de cada bola, unas más adelante que otras, se leen sueltas (`knobs`).
430. **El agua no le hace sombra a su fondo, y su color va con lo que cubre**, no con lo que recorre la mirada: con las cuentas de verdad, a treinta metros ya no se ve un arrecife; en un cuadro, sí. La espuma sale donde cubre poco, y por eso una barra de arena casi a flor es una ola. Las ondas que ya no caben en un punto esparcen lo que refleja; sin eso, el horizonte salía a columnas.
431. **La sombra de una superficie suavizada se mira desde la curva que imita** (`roundSpot`): desde el plano del triángulo, el de al lado lo tapa y el borde de la luz sale a escalones. Lo de siempre en un trazador; en una mancha plana se veía muchísimo más.
432. **El viento no toca el documento** (`draw/sway.ts`, `lean` en `packScene`). Inclina la matriz de cada copia por su altura al colocarla, con rachas que recorren el campo: vale para diez mil matas, y en cada segundo es siempre la misma. Se inclina desde el origen de cada cosa: algo ya hecho en su sitio, con el origen en el suelo, se correría entero.
433. **La pincelada es un filtro de Kuwahara que se alarga por donde van las formas** (`dab` en `finish.wgsl`): de ocho trozos alrededor de cada punto se queda con los más lisos. Junta lo menudo en toques y deja los bordes. **El sol en la lente** se mide en la propia imagen: cuánto de su disco se ve, y si una nube o una mano lo tapa, se apaga solo.
434. **Lo que calcula un guion entra de una vez**: un color por punto al hacer la malla (`mesh.build { colors }`) y una copia en cada sitio de una lista (`object.plant`). Antes, un prado con su color pedía pintar después y repartir al azar. Salió de recrear entero un corto de nueve planos de anime de verano, que es para lo que se hizo todo esto.
435. **Dibujar usa las unidades de rayos de la tarjeta** (`draw/hold.ts`). El dibujante buscaba cada rayo por programa en su propio árbol, aunque la tarjeta supiera hacerlo sola: en un prado se iban ahí casi tres de cada cuatro segundos. Con `rays.wgsl` y `mesh.wgsl` en vez de `bvh.wgsl` y `soup.wgsl`, la misma imagen. Y la geometría se queda allí quince segundos de una imagen a la siguiente, así que solo sube lo que ha cambiado de forma; dos dibujos a la vez no la comparten. Donde no hay esas unidades, todo sigue como estaba.
436. **De dieciséis puntos por píxel se pintan cuatro** (`spread`, `glean` y `picture` en `painted.wgsl`), uno por fila y por columna. Si cuentan lo mismo, los otros doce se rellenan; si no, se busca qué hay en cada uno y, cuando es algo ya pintado en ese píxel, vale su color. Van en listas compactas: la primera versión se saltaba puntos dentro de la rejilla y no ganaba nada, porque la tarjeta trabaja por grupos y un grupo a medias cuesta como uno lleno. Frente a pintarlos todos, 43 dB.
437. **Las copias de un material liso comparten receta** (`sharedTexture` en `tex/prepare.ts`). La receta de un objeto lleva su tamaño, porque unas motas de tres centímetros lo son en cualquiera; pero a un color liso, o a uno por vértice, le da igual, y en un campo de veinte mil matas, cada una con su tamaño, eran veinte mil recetas iguales por imagen. Lo mismo sus plumas y sus matrices.
438. **Un cuerpo pesa** (`rig/heft.ts`, `rig/lumps.ts`). Cada hueso es un sólido con la masa que tiene en una persona, cogido por su articulación y con un músculo que tira hacia la animación. No se dice cuánto se retrasa cada cosa: sale de lo que pesa. Se corrigen posiciones y de ellas salen las velocidades, doce veces por fotograma; un péndulo suelto va a menos del uno por mil de su fórmula.
    Los topes se corrigen uno tras otro y se pelean (el plano de la rodilla y el giro del muslo), y eso daba energía: un cuerpo tendido no paraba. Ni una articulación ni un golpe pueden darla, así que si después de corregir hay más que antes, se quita (`stir`).
439. **Con eso se hacen tres cosas.** `anim.inertia` vuelve a pasar lo que un personaje ya hace por ese cuerpo, con la cadera y las piernas clavadas a la animación, y guarda lo que cambia como una animación que se suma: entra antes de colocar pies y manos, y lo que pisa o toca sigue exacto. Con `hits`, encaja golpes. `anim.ragdoll` suelta el cuerpo entero, con la velocidad que llevara, contra la escena y contra sí mismo.
440. **Andar se ajustó midiendo, no mirando** (`WALK` en `rig/gait.ts`). El paso de antes llevaba las rodillas siempre dobladas: 14 grados de error de media frente a las curvas de los manuales de la marcha. La cadera va ahora a la altura que piden las piernas que pisan (`ride`), contando con que la pelvis gira y se ladea, y los catorce números del paso los buscó el ordenador: 5 grados. Pisar con la rodilla del todo recta daba un chasquido (acortar la pierna un milímetro mueve la rodilla catorce), y por eso va algo más doblada que en una persona. Con un pie sin dedos que se doblen no puede levantar el talón como una persona. Por escaleras se anda de otra manera (`CLIMB`): más agachado.
    La espalda se tuerce de abajo arriba, y el hombro, el codo y la mano llegan uno detrás de otro.
441. **Rozar el suelo no es pisar** (`steps` en `rig/plant.ts`). Un pie de verdad retrocede un poco justo antes de pisar, pegado al suelo; en una animación en el sitio, lo que pisa va hacia atrás a la velocidad del suelo, y lo que va mucho más despacio todavía no pisa.
442. **Nadie se queda como una foto** (`rig/life.ts`, dentro de `anim.inertia`). Cuanto más quieto lleva un rato, más se nota: respira (entra más deprisa de lo que sale), pasa el peso de una pierna a otra cada pocos segundos, con las piernas vueltas a colocar para que los pies no se muevan, y mueve la cabeza porque ha mirado otra cosa. Sale de la hora y del nombre: siempre lo mismo para el mismo personaje y distinto entre dos. Si lo que hace ya se mece por su cuenta, casi no añade: dos vaivenes a la vez son un borracho. Una animación que se suma puede ahora correr un hueso, no solo girarlo (`mixPoses`).
443. **Sentarse, levantarse y agacharse no son simétricos** (`lively` en `rig/acts.ts`). La cabeza va una décima por delante, el tronco se tuerce y carga de un lado a medio camino, y una mano llega después que la otra. Al empezar y al acabar, la postura es la de antes.
444. **El programa y los trabajos, en carpetas aparte** (`home.ts`). Con el instalador, el programa está en `versions/<versión>` y lo de la persona, en `Kulture`, dentro de su
   carpeta de usuario: una versión nueva sustituye la otra entera sin acercarse a nada suyo. En una copia del repositorio siguen juntos.
445. **Una versión nueva entra entera o no entra** (`update/install.ts`, `update/kulture.mjs`). Se baja al lado, se comprueba con la huella que va **firmada** (`update/feed.ts`:
   Ed25519; entrar en la cuenta donde se publica no basta para colar un programa) y el lanzador vigila su primer arranque: si cae o no contesta, abre la de antes en ese momento
   y no la vuelve a intentar. Se cambia sola cuando nadie ha pedido nada en veinte minutos y no hay nada sin guardar.
446. **Al cambiar de versión se sigue donde se estaba.** El diario ya tiene cada paso en el disco; la nueva lo recupera **antes** de contestar a nadie (`startServer { first }`), o la
   primera pregunta de una IA encontraría la escena vacía.
447. **Las IAs encuentran Kulture por su nombre** (`connect/clients.ts`): se apunta en el archivo de cada programa como servidor MCP, y el puente lo arranca si está cerrado. Son
   archivos ajenos: copia antes del primer cambio, se escriben de una vez, y el que no se entiende no se toca.
448. **El idioma, solo en lo que lee una persona** (`core/tongue.ts`, `viewer/js/words.js`, `en.js`). El motor habla en español y el visor traduce al enseñarlo, así que nada de lo
   guardado depende del idioma. Manda el de los menús de Windows, no el de las fechas; quien no tenga español lee inglés. `test/idioma.test.ts` falla si un texto se queda sin traducir.
449. **Estar conectada no es haber trabajado** (`present`, `stillHere` y `missing` en `engine.ts`; `stay` en `mcp/server.ts`). Una IA sale en el visor con su primera llamada, aunque solo
   lea la ayuda, y mientras su programa siga abierto: el puente avisa cada 45 segundos, y sin noticias en dos minutos y medio se la da por caída. Ese aviso no cuenta como
   trabajo: ni alarga lo reservado ni retrasa una actualización. Al presentarse deja el nombre de su programa y lleva el suyo, sin salir dos veces.

## Límites actuales (conocidos)

- Un cuerpo que cae no pone las manos ni intenta no caerse, y no sabe de lo que se mueve en la escena mientras cae: choca con todo como está cuando empieza. La inercia no toca la cadera ni las piernas.

- Pintando (`paint`): el cielo no se mueve (las nubes, quietas), una pieza que no es una copia no se dobla con el viento, solo se inclina, y los reflejos ven una luz algo más simple que la imagen. El agua es plana: sus olas son dibujo, no bulto. No hay desenfoque de movimiento: se consigue fundiendo varias tomas del mismo fotograma.

- `mesh.terrain` es una altura por punto, empujada hacia donde mira la ladera: no hay cuevas ni grandes voladizos. Los barrancos no saben de los de más arriba (no hay cuencas ni ríos) y la nieve no resbala ni se acumula al pie. Las marcas no sobreviven a una operación que cambie las caras y no van en el GLB más que horneadas en sus texturas.
- Un `limb` más gordo que la curva que hace se pliega por dentro del codo; con formas imposibles pueden quedar dos trozos de piel tocándose en una arista (cerrada, pero con cuatro caras).
- `mesh.nail` abre la carne una sola vez: para cambiar una uña hay que deshacerla. No hay cutícula aparte ni suciedad bajo el borde.

- No hay voz propia: `anim.say` mueve la boca y casa una grabación, pero no habla. Las voces de animales hechas aquí (`throat`) suenan a máquina, y las cadenas, la grava y los cristales, a medias: mejor con una grabación de capa. Los ruidos hechos no cambian de tono al pasar rápido (Doppler), y nada tapa un sonido (una pared de por medio). La boca no distingue la lengua (l, t, d se ven igual). Los ojos pintados en la piel no giran ni se cierran. No hay arrugas ni lágrimas.
- La ropa guarda las arrugas de estar de pie: al doblar un codo no salen otras, y una falda sigue a las piernas sin ondear. No lleva costuras, botones ni bolsillos. En un cuerpo con los brazos fundidos al tronco, la manga también se funde.
- Los dedos se cierran sobre la cosa como está al cogerla: si luego cambia de forma o de tamaño, hay que repetir la orden. Un libro se coge con la palma encima, no por el canto. No hay agarre para escribir ni para usar una herramienta por el mango.
- A cuatro patas, por una escalera el lomo da algún tirón. Andando por un tren con escalones, el relieve es el del momento en que se dio la orden.
- La estela no la dejan el humo ni el fuego, ni los cambios de un material o de una forma que cambia de triángulos (se avisa). El entorno no gira con el obturador abierto.
- Los rótulos son letras planas: sin emojis y sin girar; las escrituras de la India, el birmano y el jemer salen letra a letra, sin juntarse (se avisa). Un GIF no se retoma si se corta. El tamaño va de 64 a 3840 de ancho, y hasta 60 fotogramas por
  segundo. «Cortado» y «fuera del cuadro» dicen lo que pasa, también cuando es queriendo (un primer plano). Si se cierra el motor a mitad, se pierde como mucho un
  grupo de 24 fotogramas.
- En el visor en movimiento y en un GLB, el corte de una booleana viva no sigue a su herramienta ni una fila a su curva (en `look`, render y vídeo, sí). Lo que se lleva cogido puede atravesar el cuerpo de quien lo lleva sin que
  `ask motion` lo diga.

- `anim.plant` entiende el suelo como un plano horizontal; `anim.walk` sí sigue cuestas y escaleras. La mano que lleva algo al dar la vuelta puede rozar lo que haya encima de donde lo deja. Los dedos del pie no se doblan (la plantilla no los tiene).
- Una forma clave mueve los vértices en línea recta: un párpado que se cierra a medias no rueda sobre el ojo (se arregla con
  otra forma a mitad de camino). No todas las operaciones valen dentro de `morph.make`: solo las que mueven vértices.

- Los cambios de varios agentes van de uno en uno: mientras un guion largo trabaja, los demás miran y miden, pero sus cambios esperan. Con más de
  200 MB de mallas, lo pesado va de uno en uno. La copia automática de `io new` y `open { force }` se escribe en el hilo principal.
- Las reservas son voluntarias: sin ellas, dos agentes pueden editar el mismo objeto y gana el último (se avisa). Mover un grupo
  mueve también lo que otro tenga reservado dentro de él.
- El documento abierto es uno para todos: `io open` y `new` cambian el de los demás (se niegan si alguien tiene algo reservado).
- El volumen compartido solo se mide entre sólidos cerrados; entre mallas abiertas (un plano, una tela) se sabe si
  se tocan, pero no cuánto se meten.
- Resaltar caras o aristas en `look` no funciona en objetos con modificadores.
- Los límites de giro son de cada hueso por separado (un cono y un giro, o una bisagra): no se estrechan según lo que haga el vecino, y el brazo solo evita el eje del pecho, no la malla: una mano puede hundirse en la ropa.
- Los esqueletos hechos antes de los límites no los tienen hasta que se piden con `rig.limits { template }`, y los importados, si no se reconoce su cuerpo.
- Piel por combinación lineal de matrices: en giros muy grandes las articulaciones gruesas pierden volumen o se
  pliegan por dentro (lo mide `ask skin`). Sin formas clave correctivas todavía.
- Mientras una malla está posada, las ediciones de malla (`mesh.*`, `sculpt.*`) trabajan sobre su forma en reposo.
- Borrar un esqueleto borra sus hijos, y las mallas vinculadas lo son: para quitar solo el esqueleto,
  `rig.unbind` antes. Duplicar en espejo un esqueleto no refleja sus huesos.
- Si una malla se mueve respecto a su esqueleto después de vincularla, el GLB la coloca donde estaba al vincular.
- En el GLB la escena va muestreada a 30 fotogramas por segundo (`fps` lo cambia), con interpolación lineal: entre dos, lo más rápido (un pie en el aire) se
  aparta unos milímetros. No van los cambios de un material con texturas (salvo la luz que emite) ni esconder a mitad una malla con esqueleto; los dos se
  avisan. Blender 5.2 lee mal la potencia animada de focos y puntos (se le olvida un factor 4π); la fija la lee bien.
- Lo que cae con `record` choca con lo demás donde esté al soltarlo: lo que se mueva mientras tanto no lo empuja (se avisa).
- Un esqueleto importado con huesos que se estiran más por un lado que por otro crece igual por todos (se avisa). Solo se guardan los cuatro huesos que más tiran.
- El bisel necesita aristas con dos caras y vértices rodeados de caras: los bordes abiertos se saltan.
- En vértices donde se juntan biseles y aristas sin biselar en ángulos muy cerrados, la tapa del vértice es un
  abanico sencillo: correcto y cerrado, pero menos fino que el casquete de una esquina limpia.
- Los modificadores que no admiten la matriz que se hornea (un bisel o un grosor en un objeto estirado, un espejo que
  quedaría inclinado) se aplican al usar `object.apply` o reflejar una copia: la forma no cambia, pero dejan de ser editables.
- Al comparar con una foto, el recorte automático acierta en fondos lisos; en 9 de las 23 fotos de museo con las que se mide hay
  que señalarle algo (plata, cristal, sombras marcadas, bronce oscuro sobre negro); con unos puntos salen todas. Los arreglos mueven, escalan o quitan piezas enteras: lo que falta hay que
  modelarlo. Un modelo de solo bloques apenas corrige la cámara.
- `mesh.bridge` no comprueba si el puente atraviesa otra parte de la pieza.
- `look` enseña lo que hay detrás del vidrio, pero no lo dobla: no refracta, y de una pieza clara se ve solo su cara de delante. Mientras se repasan pasos deprisa, el visor usa el color medio de los
  materiales con capas; al parar, pone sus texturas.
- La sombra de una foto recortada tiene su forma solo si la foto decide sola la opacidad; con máscara, con piezas o con
  otra capa que la toque, sale uniforme, según la opacidad media. Los rebotes de luz usan siempre la media.
- Al importar se quedan fuera los cambios de los materiales en el tiempo y las texturas KTX2 (queda su color liso); se avisa. Las caras de una sola cara se ven por los dos lados.
- De USD no se leen curvas, volúmenes, puntos, la luz del cielo, «value clips», fotos EXR ni varias losetas (UDIM); se dice al importar. El FBX se ha comprobado con los dos lectores de Blender, con three.js y con Unity (allí las imágenes se sacan con «Extract Textures», a una carpeta llamada Textures), no con Unreal ni Maya.
- El GLB no lleva el entorno, y las luces solo con `lights: true` (un panel va como un foco muy abierto); OBJ y STL salen sin texturas.
  Quien ignore las tangentes del archivo y calcule las suyas (Blender lo hace) verá el relieve algo distinto
  en caras muy inclinadas respecto a su carta.
- Hornear la pieza más grande de una escena tarda unos 10 s (en segundo plano; mientras, se ve en baja
  resolución). El relieve del visor es aproximado en caras muy inclinadas respecto a su carta.
- Sin `caustics: true`, el vidrio proyecta una sombra aproximada. Con él, la luz que junta sale de verdad, pero una luz que se ve de menos de cuatro grados (el sol, una bombilla sin tamaño) sigue con la sombra aproximada: casi ningún camino acertaría en ella.
- Lo de `volume.create` son figuras sin simulación, quietas en el visor. Lo de `volume.simulate` necesita tarjeta gráfica (doce búferes por sombreador), no empuja a lo que toca, no prende a otras cosas, lleva un solo color de humo y se deshace en los bordes de su caja; junto a una pared puede ganar o perder hasta una quinta parte del humo. Ninguno se exporta
  a GLB, OBJ ni STL (a un juego, con `video: { sheet }`), y no se leen ni se escriben OpenVDB. La niebla es una capa horizontal sin límites a los lados
  y el visor no la dibuja. En el visor, una llama se pinta entera delante de lo que tiene dentro. Dentro de un vidrio macizo no hay aire.
- La primera imagen con aire en un motor recién encendido puede esperar unos 10 a 20 s a que la tarjeta compile su sombreador; se va haciendo
  en segundo plano al arrancar, y el controlador lo recuerda.
- El filtro de ruido emborrona un poco lo muy fino y repetido (hierba lejana, vetas de un suelo) con menos de unas
  64 muestras.
- Las copias de un personaje en posturas distintas no comparten nada: cada postura es otra forma, con su árbol.
- Un proyecto con copias (`"kulture": 2`) no lo abre un Kulture anterior a la 0.6, ni uno grande (`3`, a granel) uno anterior a este: contesta que es de un Kulture más nuevo.
- Un proyecto con mallas muy finas (una alfombra de 260 000 fibras) ocupa decenas de megas aunque vaya comprimido.
- Lo que cae se queda donde paró: si luego se mueve la mesa, hay que volver a soltarlo o colgarlo de ella. No hay
  muelles, y un trozo no vuelve a romperse. Todas las piezas de una llamada comparten el
  rozamiento, y pesan según su volumen y su `density`. Lo que cuelga de un padre estirado más en un eje que en otro no puede caer.
- La luz guardada no sabe por dónde llega: el relieve fino cuenta al guardarla y no cambia después, y los brillos los pone quien la usa. Una pieza que se mueve la lleva como estaba. Los grupos necesitan tarjeta gráfica.
- `fluid.dew` no resbala ni se junta con el tiempo, no deja regueros y llega a 9.000 gotas; en algo que se dobla o cambia de forma, no la siguen. `critique` no sabe si una cosa metida en otra asoma por donde no debe: se mira con `look { camera, crop }`. Los avisos de lo que no se ve no miran las máscaras de cantos y de huecos.
- Las partículas chocan con la escena como está cuando empiezan, quieta: no notan una puerta que se abre después, no empujan nada, no se amontonan ni se tocan entre ellas. No van a GLB, OBJ ni STL. La red que quita el ruido se come lo que mide menos de un píxel: por eso las motas de polvo van más grandes que las de verdad. `volume.create { look: "groundfog" }` no rodea las cosas.
- `fluid.splash` solo nota el suelo o la mesa que tiene justo debajo; lo demás lo atraviesa. La tensión no tira de la lámina entera: no se encoge como una pompa ni se cierra una corona, y lo que se queda unido no empuja a lo que se rompe. Lo que llega al suelo todavía en lámina frena y se tiende, sin salpicar; donde se dobla al posarse queda alguna raya fina en el charco.
- La tela se simula al crearla; después es una malla normal: si se mueve lo que tiene debajo, hay que volver a echarla (o simularla con `moving`, y aun así solo sabe lo que se movía en ese momento: si cambia la animación, se repite).
- El visor usa su propia iluminación: no enseña las luces ni el entorno de la escena (sí el render terminado).
- **De malla:** un bisel en una unión hecha al azar aún puede salir mal sin decirlo (25 de 400 en la prueba más dura, casi siempre una cara doblada donde el ancho cae a cero), y el rincón de una L con todos los cantos redondeados deja un pellizco. Unir cientos de piezas pesadas de golpe va más lento que en Blender (500 esferas,
  2,5 s contra 0,8). Un punto del borde de una lámina no se puede sacar en pico: se dice.
- **De movimiento:** las claves de un esqueleto son posturas enteras. Dar la vuelta a varios movimientos que parten unos de otros no siempre es la película al revés: se mide y se avisa. En el visor va su luz de estudio, y una malla con esqueleto cuyos modificadores cambian va al GLB como está ahora. Revisar (`ask motion`) una escalera de cien
  piezas que crece tarda unos segundos: hay que rehacerla en cada instante.
- **De personajes:** `anim.act` y `anim.use` son de dos piernas (las cuatro patas, `anim.walk` y `anim.gait`). `climb` llega a dos tercios de la altura del cuerpo; no hay colgarse, nadar ni pelear. Una puerta corredera no se abre con `anim.use`, y una herramienta cogida no se usa. Encadenando muchas acciones al azar, una de cada doce
  cadenas tiene algún tirón, y al sentarse o acostarse se roza un 3 o 4 % con cojines y embozo.
- **De imagen:** los fotogramas de un vídeo en EXR se hacen de uno en uno, sin apoyarse en los de alrededor, y sin rótulos ni fundidos. Con humo, fuego o niebla no hay foto de fondo. Por capas, hasta unos 120 megapíxeles; un WebP, 16383 puntos de lado; un .mp4, 3840. AVIF y HEIC se leen solo en Windows con sus extensiones y no se
  escriben, tampoco JPEG 2000. Por un vidrio pulido se ve la foto de fondo sin doblarse, y el esmerilado la tapa. `reuse` no vale tras una imagen por capas o enorme. Con `noise`, una chispa rarísima que no haya salido en las 32 primeras muestras no se echa de menos.
- **Del laboratorio (`finish`):** va con el procesador, no con la tarjeta. No están ACES 2.0, las gamas amplias (P3, Rec. 2020) ni el HDR. En un vídeo no van `crop`, `size`, `focus` ni las máscaras por distancia u objeto.
- **De archivos:** se guarda solo dentro de `proyectos/`. De un SVG no van los rellenos con dibujo que no sea una imagen, las máscaras con grises, los filtros, las puntas de flecha ni el texto en curva (se dicen). Lo que está en una colección apagada no se ve aunque esté también en otra encendida, ni se exporta.
