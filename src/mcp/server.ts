#!/usr/bin/env node
// Servidor MCP de Kulture (stdio). Cualquier agente que hable MCP (Claude Code, Claude Desktop, Hermes...)
// obtiene siete herramientas. Pocas herramientas y bien documentadas en vez de cientos: el catálogo de
// operaciones se pide con kulture_help cuando hace falta, así no ocupa contexto.
// Este proceso es un puente fino: reenvía cada llamada al servidor local de Kulture (y lo arranca si no está),
// de modo que todos los agentes trabajan sobre el mismo documento y el visor lo ve todo.

import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { BASE, call } from "../client.ts"
import { VERSION } from "../core/version.ts"

let agentName = process.env.KULTURE_AGENT || ""
/** Mientras el agente no diga cómo se llama va con el nombre de su programa, que puede no ser único: con esto el motor los distingue. */
let client: string | undefined = randomUUID()
if (agentName) client = undefined

const obj = (properties: Record<string, unknown>, required: string[] = [], additional = false) => ({ type: "object", properties, required, additionalProperties: additional })

const TOOLS = [
  {
    name: "kulture_help",
    description:
      "Kulture: 3D modeling, animation and rendering for AI agents; START HERE when the user mentions Kulture. The docs are in Spanish; answer the user in their language. — Modelado 3D hecho para IAs (metros, Z arriba, -Y frente). EMPIEZA AQUÍ: sin argumentos devuelve las convenciones, el flujo de trabajo y la lista de operaciones por familia. Con `topic` detalla una familia (mesh, object, component, curve, clay, sculpt, cloth, soft, fluid, force, particles, hair, head, uv, modifier, material, layer, light, camera, scene, volume, rig, anim, morph, sound, title), una operación (mesh.extrude o bridge) o un tema (script, variants, team, copies, faces, edges, points, physics, soft, clothes, liquids, particles, materials, photos, unwrap, masks, pieces, presets, lights, air, render, finish, passes, layers, drawn, paint, easing, formulas, video, reference, animation, characters, acting, face, hands, sound, sfx, titles, look, ask, history, io). Para que algo se mueva, con o sin esqueleto: help { topic: 'animation' }; para que un personaje ande hasta un sitio, coja algo o mire: help { topic: 'acting' }. Para modelar a partir de una foto o un dibujo: help { topic: 'reference' }.",
    inputSchema: obj({ topic: { type: ["string", "array"], items: { type: "string" }, description: "Familia, operación o tema; o una lista, para traer varios de una vez." } }),
  },
  {
    name: "kulture_do",
    description:
      "Modela. Lo normal es `script`: un guion en JavaScript recortado donde cada operación es una función, con variables, bucles, funciones y grupos; léelo una vez en kulture_help { topic: 'script' }. Ejemplo: const m = material.create('roble', { preset: 'wood' }); for (const p of grid(2, 2, 0.8, 0.5)) mesh.cylinder('pata', { radius: 0.03, height: 0.7, at: p + [0, 0, 0.35], material: m }). Para pocas cosas sueltas, `ops`: lista de { op: 'familia.nombre', ...parámetros }. Se aplica entero o nada; los errores dicen línea y arreglo. Devuelve las medidas de lo creado; con look: true, también la imagen.",
    inputSchema: obj({
      script: { type: "string", description: "El guion." },
      args: { type: "object", description: "Datos para el guion: { ancho: 1.2 }." },
      library: { type: "object", description: "Funciones y constantes que se guardan en el proyecto para todos los guiones: { mano: 'function dedo(p, r) { … }' }. Con null se quita una." },
      ops: { type: "array", description: "En vez de script, operaciones en orden: [{\"op\":\"mesh.box\",\"name\":\"torso\",\"size\":[0.6,0.35,0.8]},{\"op\":\"mesh.extrude\",\"target\":\"torso\",\"faces\":\"top\",\"distance\":0.1}]", items: { type: "object" } },
      look: { description: "true, o las opciones de kulture_look ({ view, focus, size… }): devuelve también la imagen." },
      dryRun: { type: "boolean", description: "Probar sin aplicar." },
      variants: { type: "array", description: "Probar varias versiones sin tocar la escena y verlas juntas: [{ name: 'fina', args: { r: 0.015 } }, { name: 'gruesa', args: { r: 0.03 } }], con el guion común en `script`; o con `ops` propias. Máximo 12.", items: { type: "object" } },
      ask: { description: "Con variants, la pregunta que se hace en cada una: { what: 'compare' } (parecido a la foto), { what: 'critique' }, { what: 'measure', object: 'mesa' }…" },
      keep: { type: "string", description: "Se queda con una de las variantes que acabas de probar: su nombre, o 'best'." },
      label: { type: "string", description: "Título de este paso en el historial (por ejemplo «Bloqueo del torso»)." },
    }),
  },
  {
    name: "kulture_ask",
    description:
      "Consulta la escena en números. what: scene (todos los objetos), object {id} (detalle, regiones, salud), measure {a, b} (distancias y huecos), select {object, faces}, {object, edges} o {object, points} (qué casa una selección), health {object?} (agujeros, caras malas, si se atraviesa y dónde), contacts {object?, tolerance?} (medido en las superficies: qué se toca, qué se atraviesa y cuánto, qué flota y a qué distancia, qué asoma bajo el suelo), critique {id?} (qué delata a la imagen de una cámara como hecha por ordenador, con la operación que lo arregla: pídela antes del render bueno), pixel {at: [x, y], id?, width?} (de quién es ese punto de la imagen y qué tiene detrás), seen {id?} (qué sale por una cámara, qué queda tapado y qué fuera), materials, texture {object}, lights, rig {id?, bones?} (huesos con su posición actual, cuánto gira cada uno, poses guardadas, animaciones y mallas vinculadas), skin {object} (calidad del vínculo: qué mueve cada hueso y qué pasa al doblar cada articulación 60°), reference {id?, at?, rows?} (mide en la foto enganchada con camera.match: tamaño, dónde cae cada punto, colores, ancho a cada altura), compare {id?} (tu modelo contra esa foto: nota, qué sobra, qué falta y qué operación lo arregla), motion {id?, from?, to?} (lo que está animado: qué hace cada cosa y cuándo, a qué velocidad, y qué falla: saltos, choques, cosas bajo el suelo o en el aire, cuándo se salen de cámara), animatable {id | material} (todo lo que se le puede animar, por su nombre; id 'scene', la escena), curves {id?, values?, from?, to?, count?} (cómo va cada valor animado, en números), history. Casi todas admiten time: cómo está la escena en ese segundo.",
    inputSchema: obj({ what: { type: "string", enum: ["scene", "collections", "object", "measure", "select", "health", "contacts", "materials", "texture", "lights", "rig", "skin", "reference", "compare", "critique", "pixel", "seen", "motion", "animatable", "curves", "sound", "curve", "component", "history"] } }, ["what"], true),
  },
  {
    name: "kulture_look",
    description:
      "Devuelve una imagen de la escena para comprobar el resultado con los ojos. Sin argumentos: hoja con frente, derecha, arriba y perspectiva, con nombres y barra de escala. Opciones: view (front, right, top, persp, persp-back, low, high... o {azimuth, elevation}), views (lista), focus (id o ids), only, mode (shaded, clay, objects, regions, normals), wire, highlight {object, faces} o {object, edges}, size, zoom, bones (true por defecto: dibuja los huesos, izquierda naranja y derecha azul; 'names' con sus nombres; false sin ellos). anim {clip, rig?, frames?}: hoja de fotogramas de una animación con la misma cámara en todos, más la posición de manos, pies y cabeza en cada instante y el punto más bajo de la malla. time: la escena en ese segundo de la animación. times: una hoja con varios instantes (6, [0, 0.5, 1] o { from, to, count }) desde la misma vista o por una cámara, y en números lo que ha cambiado de cada cosa. curves: true (con focus): las curvas de lo que se anima, dibujadas. sound: el nombre de un sonido, o varios: cómo es por dentro, dibujado, que oírlo no se puede. compare: true (o la cámara): con una foto enganchada por camera.match, devuelve la foto, lo tuyo y las diferencias, con lo que falta en centímetros y las operaciones que lo arreglan. reference: true (o la cámara): esa foto con una cuadrícula de 0 a 1 y qué se ha tomado por sujeto; con crop [izq, arriba, der, abajo], un trozo de cerca. El magenta indica caras vistas por detrás (hueco o normales invertidas).",
    inputSchema: obj({}, [], true),
  },
  {
    name: "kulture_history",
    description: "Historial del documento. action: undo {steps?} y redo {steps?} (tus pasos, aunque otro agente haya trabajado después; con anyone: true, lo último de quien sea), goto {seq}, checkpoint {name}, restore {name}, list {last?}.",
    inputSchema: obj({ action: { type: "string", enum: ["undo", "redo", "goto", "checkpoint", "restore", "list"] } }, ["action"], true),
  },
  {
    name: "kulture_render",
    description:
      "La imagen FINAL: un trazador de caminos con los materiales (y sus capas), las luces, la cámara activa y el entorno de la escena. Devuelve la imagen y números para juzgarla sin mirarla (exposición, luminancia, quemados, ruido, cuánto ocupa el sujeto) con avisos. Opciones: quality (preview, draft, normal, high), width y aspect ('16:9', '1:1'…), camera (id) o view (como en look) si no hay cámara, focus, samples, noise ('clean': para en cada punto cuando está limpio), maxSeconds, exposure, tone, contrast, saturation, warmth, bloom, vignette, background (también una foto o 'transparent'), passes y layers (la imagen por partes o por capas, en un EXR), file (.png, .jpg, .webp, .tif, .exr…). Si tarda más que `wait` (40 s por defecto) devuelve lo que lleva con status 'running' y un `job`: pídelo después con { job }. { reuse: true, exposure | tone | contrast | warmth | bloom… } vuelve a revelar el último render sin trazar. finish: [{ glow: 0.4 }, { contrast: 1.1 }, { vignette: 0.25 }] retoca el último render, un archivo (from) o un vídeo entero sin volver a calcularlos: help topic 'finish'. Usa la tarjeta gráfica si la hay (device: 'cpu' la evita). compare: true renderiza desde la cámara de la foto (camera.match) y compara también colores y luz. { material: id } renderiza una bola y un cubo de prueba con ese material. time: el segundo de la animación que se retrata; shutter: 0.5 le pone estela a lo que se mueve; moving: [{ target, move, turn… }] hace una foto movida sin animar nada. video: true (o { from, to, seconds, fps, turntable, cuts }) hace un MP4 de la escena entera, o una vuelta alrededor si nada se mueve: va por su cuenta y se le pregunta con { job }; quality 'preview' es el ensayo de segundos, y `problems` dice qué falla y cuándo (help topic 'video'). video: { sheet: { of: id, frames: 64 } } saca un efecto en una hoja de fotogramas transparente, para un juego. Antes: scene.studio monta fondo, luces y cámara en una operación. Usa kulture_look para comprobaciones rápidas; esto, para el resultado.",
    inputSchema: obj({ quality: { type: "string", enum: ["sketch", "preview", "draft", "normal", "high"] }, width: { type: "number" }, aspect: { type: "string" }, job: { type: "string" }, video: { description: "true, o { from, to, seconds, fps, turntable, cuts }: un vídeo MP4 en vez de una imagen. { sheet: { of, frames } }: todos los fotogramas en un PNG." }, finish: { description: "Lista de retoques sobre una imagen ya hecha, en orden: [{ glow: 0.4 }, { contrast: 1.1 }]. help { topic: 'finish' }." } }, [], true),
  },
  {
    name: "kulture_io",
    description: "Archivos. action: save {file?}, open {file, version?, force?}, new {name?, force?}, recover {id?, step?, drop?} (lo que quedó sin guardar si se cerró de golpe: se apunta solo a cada paso), versions {file?} (las de antes de cada guardado; se abren con open y version), export {format: glb | gltf | fbx | usdz | obj | stl | 3mf | ply | bvh | svg, file?, objects?, textureSize?, lights?, fps?, compress?, variants?}; el glb lleva dentro las texturas horneadas de los materiales con capas, los esqueletos con sus pesos y animaciones, las cámaras y una animación «escena» con todo lo que se mueve (obj y stl salen con la pose actual). capture {target, from, faces?, size?, reach?, cut?, shade?} (para juegos: pasa a la malla ligera `target`, sobre sus UV, el color, el relieve, el brillo y lo hundido de las finas `from`; con `faces`, la ligera la saca él con esos triángulos), library {query, kind?: texture | hdri | model, limit?} busca en la biblioteca de Poly Haven (fotos de materiales, cielos y modelos CC0) y devuelve una hoja de miniaturas con sus medidas; fetch {id, resolution?} descarga una para usarla con material.create { photo: id }, scene.environment { image: id } u object.import. Todos los archivos van dentro de la carpeta proyectos/ de Kulture (rutas relativas a ella). Si hay cambios sin guardar, open y new se niegan; con force: true guardan antes una copia en proyectos/autoguardado/.",
    inputSchema: obj({ action: { type: "string", enum: ["save", "open", "new", "recover", "versions", "export", "capture", "library", "fetch"] }, query: { type: "string" }, id: { type: "string" }, file: { type: "string" } }, ["action"], true),
  },
  {
    name: "kulture_session",
    description: "Connect to Kulture: call this first when the user asks you to connect, with your name in `agent`. — Conéctate: es lo primero si la persona te pide que te conectes a Kulture. Preséntate con tu nombre de agente: recibes un color en el visor y ves qué otros agentes están trabajando en el documento y qué tienen reservado. Si no eres el único, reserva lo que vayas a tocar: reserve: ['personaje'] (con todo lo que cuelga de él) y release al acabar.",
    inputSchema: obj({
      agent: { type: "string", description: "Tu nombre (corto y único)." },
      reserve: { description: "Objetos que nadie más podrá cambiar mientras trabajas: un id, un comodín o una lista." },
      why: { type: "string", description: "Para qué los quieres, en pocas palabras. Lo ven los demás." },
      release: { description: "Lo que sueltas: true (todo) o una lista." },
    }),
  },
]

const text = (v: unknown) => ({ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) })

async function callTool(name: string, args: Record<string, any>) {
  const body = { ...args }
  let was: string | undefined
  if (name === "kulture_session" && typeof args.agent === "string" && args.agent) (agentName = args.agent), (was = client), (client = undefined)
  if (agentName && !body.agent) body.agent = agentName
  const route = name.replace("kulture_", "")
  const r = await call(route, body, body.agent === agentName ? client : undefined, was)
  stay()
  if ((route === "do" || route === "io") && r?.png) {
    const { png, ...rest } = r
    return { content: [{ type: "image", data: png, mimeType: "image/png" }, text(rest)] }
  }
  if (route === "look" && r?.ok && r.png) return { content: [{ type: "image", data: r.png, mimeType: "image/png" }, text(r.info)] }
  if (route === "render" && r?.png) return { content: [{ type: "image", data: r.png, mimeType: "image/png" }, text({ ok: r.ok, status: r.status, job: r.job, file: r.file, info: r.info })], isError: r.ok === false }
  return { content: [text(r)], isError: r?.ok === false }
}

const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n")

const tell = (what: string, ms: number): Promise<unknown> => fetch(`${BASE}/api/${what}`, { method: "POST", headers: { "Content-Type": "application/json", ...(client ? { "X-Kulture-Client": client } : {}) }, body: JSON.stringify(what === "bye" && client ? {} : { agent: agentName }), signal: AbortSignal.timeout(ms) }).catch(() => {})
let staying: ReturnType<typeof setInterval> | undefined
/** Desde la primera vez que usa Kulture, su puente dice cada poco que sigue ahí: así el visor sabe quién está conectado aunque calle. No arranca el motor si está cerrado. */
function stay(): void {
  if (staying) return
  void tell("here", 2000)
  staying = setInterval(() => void tell("here", 2000), 45_000)
  staying.unref()
}
// Al cerrarse el agente se suelta lo que tenía reservado. Si el motor no está, no hay nada que soltar
const bye = () => (clearInterval(staying), tell("bye", 2000))

createInterface({ input: process.stdin }).on("close", bye).on("line", async (line) => {
  if (!line.trim()) return
  let msg: any
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON no válido" } })
  }
  const { id, method, params } = msg
  const reply = (result: unknown) => id !== undefined && send({ jsonrpc: "2.0", id, result })
  try {
    if (method === "initialize") {
      if (!agentName && params?.clientInfo?.name) agentName = String(params.clientInfo.name).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 24)
      return reply({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "kulture", version: VERSION },
        instructions:
          "Kulture es un programa de modelado 3D hecho para IAs. Llama primero a kulture_help. Modela con guiones en kulture_do, mide con kulture_ask, comprueba con kulture_look y saca la imagen final con kulture_render. El usuario ve en vivo lo que haces en el visor, así que usa `label` para titular cada paso, en el idioma de la persona. — Kulture is a 3D modeling program for AI agents. Call kulture_help first. The help is in Spanish; talk to the user, and name objects and steps, in the user's language.",
      })
    }
    if (method === "notifications/initialized" || method?.startsWith("notifications/")) return
    if (method === "ping") return reply({})
    if (method === "tools/list") return reply({ tools: TOOLS })
    if (method === "tools/call") {
      const tool = TOOLS.find((t) => t.name === params?.name)
      if (!tool) return reply({ content: [text({ ok: false, error: { code: "unknown_tool", message: `No existe la herramienta "${params?.name}".`, hint: `Herramientas: ${TOOLS.map((t) => t.name).join(", ")}.` } })], isError: true })
      return reply(await callTool(tool.name, params.arguments ?? {}))
    }
    if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Método no soportado: ${method}` } })
  } catch (e) {
    if (id !== undefined) reply({ content: [text({ ok: false, error: { code: "bridge", message: (e as Error).message } })], isError: true })
  }
})
