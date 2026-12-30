// La escena en USDZ: lo que abre un iPhone en realidad aumentada, y el idioma común de los estudios. Es un zip sin comprimir con la escena en
// texto (usda) y sus imágenes. Se parte del glTF que ya se sabe escribir.

import { zipped } from "./zipfile.ts"
import { type Mat4, DEG, m4 } from "../math/vec.ts"
import { type Quat, qrot } from "../rig/rig.ts"
import { type Gltf, type Track, valueAt } from "./gltf-read.ts"

const FPS = 30
const f = (v: number): string => { const x = Math.abs(v) < 1e-12 ? 0 : v; return Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(8))) }
const tup = (v: ArrayLike<number>): string => `(${Array.from(v, f).join(", ")})`
const many = (v: ArrayLike<number>, per: number): string => { const out: string[] = []; for (let i = 0; i < v.length; i += per) out.push(per === 1 ? f(v[i]) : tup(Array.from({ length: per }, (_, k) => v[i + k]))); return `[${out.join(", ")}]` }
/** Las matrices de USD van por filas y multiplican por la izquierda: escritas, son las nuestras tal cual. */
const mat = (m: ArrayLike<number>): string => `( ${[0, 4, 8, 12].map((o) => tup([m[o], m[o + 1], m[o + 2], m[o + 3]])).join(", ")} )`
/** En USD el giro va con la parte real delante. */
const quat = (q: readonly number[]): string => tup([q[3], q[0], q[1], q[2]])
const str = (s: string): string => JSON.stringify(s)
const matrixOf = (t: readonly number[], q: Quat, s: readonly number[]): Mat4 => { const x = qrot(q, [s[0], 0, 0]), y = qrot(q, [0, s[1], 0]), z = qrot(q, [0, 0, s[2]]); return [...x, 0, ...y, 0, ...z, 0, t[0], t[1], t[2], 1] }

export function gltfToUSDZ(g: Gltf): Buffer {
  const { json } = g, files: { name: string; data: Buffer }[] = [], out: string[] = [], nodes: any[] = json.nodes, up = g.parents(), a = json.animations?.[0], tracks: Track[] = a ? g.tracks(a) : [], end = Math.max(0, ...tracks.map((t) => t.times[t.times.length - 1]))
  const by = new Map<number, Partial<Record<Track["path"], Track>>>()
  for (const t of tracks) { if (!by.has(t.node)) by.set(t.node, {}); by.get(t.node)![t.path] = t }
  let depth = 0
  const line = (s: string): void => void out.push(`${"    ".repeat(depth)}${s}`), open = (head: string, meta: string[] = []): void => { if (meta.length) { line(`${head} (`); for (const m of meta) line(`    ${m}`); line(")") } else line(head); line("{"); depth++ }, close = (): void => { depth--; line("}") }, timed = (s: string): void => { line(`${s}.timeSamples = {`); depth++ }, noted = (s: string, ...meta: string[]): void => { line(`${s} (`); for (const m of meta) line(`    ${m}`); line(")") }
  /** Un nombre que vale en USD y no se repite entre hermanos. */
  const taken = new Map<string, Set<string>>(), named = (where: string, name: string): string => { const base = (name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_]/g, "_") || "pieza").replace(/^(\d)/, "_$1"), used = taken.get(where) ?? new Set(); taken.set(where, used); let n = base; for (let i = 2; used.has(n); i++) n = `${base}_${i}`; used.add(n); return n }
  /** Un valor que cambia: sus instantes, en fotogramas. */
  const sampled = (kind: string, name: string, t: Track, write: (v: number[]) => string): void => {
    timed(`${kind} ${name}`)
    // Entre dos claves USD va recto, igual que glTF; lo que salta, con una justo antes
    t.times.forEach((s, i) => { if (t.step && i) line(`${f(s * FPS - 1e-3)}: ${write(valueAt(t, t.times[i - 1]))},`); line(`${f(s * FPS)}: ${write(valueAt(t, s))},`) })
    close()
  }
  const pose = (i: number): void => {
    const { t, q, s } = g.local(i), m = by.get(i) ?? {}
    line(`double3 xformOp:translate = ${tup(t)}`)
    if (m.translation) sampled("double3", "xformOp:translate", m.translation, tup)
    line(`quatf xformOp:orient = ${quat(q)}`)
    if (m.rotation) sampled("quatf", "xformOp:orient", m.rotation, quat)
    line(`float3 xformOp:scale = ${tup(s)}`)
    if (m.scale) sampled("float3", "xformOp:scale", m.scale, tup)
    line('uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]')
  }
  const localAt = (i: number, t: number): Mat4 => { const l = g.local(i), m = by.get(i) ?? {}; return matrixOf(m.translation ? valueAt(m.translation, t) : l.t, (m.rotation ? valueAt(m.rotation, t) : l.q) as Quat, m.scale ? valueAt(m.scale, t) : l.s) }, worldAt = (i: number, t: number): Mat4 => (up[i] < 0 ? localAt(i, t) : m4.mul(worldAt(up[i], t), localAt(i, t)))

  // ---- materiales
  const names = (json.materials ?? []).map((m: any) => named("/Escena/Materiales", m.name ?? "material")), pictures = new Map<number, string>()
  const picture = (tex: number): string => { const src = json.textures[tex].source; let n = pictures.get(src); if (!n) { const img = json.images[src], data = g.bytes(img.bufferView); n = `imagenes/${named("imagenes", img.name ?? "imagen")}.${data[0] === 0x89 ? "png" : "jpg"}`; pictures.set(src, n); files.push({ name: n, data }) } return n }
  const paint = (m: any, name: string): void => {
    const path = `/Escena/Materiales/${name}`, b = m.pbrMetallicRoughness ?? {}, c = b.baseColorFactor ?? [1, 1, 1, 1], glow = (m.emissiveFactor ?? [0, 0, 0]).map((v: number) => v * (m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1)), clear = m.extensions?.KHR_materials_transmission?.transmissionFactor ?? 0, coat = m.extensions?.KHR_materials_clearcoat
    open(`def Material ${str(name)}`)
    line(`token outputs:surface.connect = <${path}/Superficie.outputs:surface>`)
    const maps: [string, any, string, string, string][] = []
    if (b.baseColorTexture) maps.push(["color", b.baseColorTexture, "diffuseColor", "rgb", "sRGB"])
    if (b.metallicRoughnessTexture) maps.push(["acabado", b.metallicRoughnessTexture, "roughness", "g", "raw"])
    if (m.normalTexture) maps.push(["normales", m.normalTexture, "normal", "rgb", "raw"])
    if (m.emissiveTexture) maps.push(["luz", m.emissiveTexture, "emissiveColor", "rgb", "sRGB"])
    const has = (n: string): boolean => maps.some((x) => x[2] === n), wire = (kind: string, input: string, from: string, channel: string): void => line(`${kind} inputs:${input}.connect = <${path}/${from}.outputs:${channel}>`)
    open('def Shader "Superficie"')
    line('uniform token info:id = "UsdPreviewSurface"')
    if (has("diffuseColor")) wire("color3f", "diffuseColor", "color", "rgb")
    else line(`color3f inputs:diffuseColor = ${tup(c.slice(0, 3))}`)
    if (has("roughness")) (wire("float", "roughness", "acabado", "g"), wire("float", "metallic", "acabado", "b"))
    else (line(`float inputs:roughness = ${f(b.roughnessFactor ?? 1)}`), line(`float inputs:metallic = ${f(b.metallicFactor ?? 1)}`))
    if (has("normal")) wire("normal3f", "normal", "normales", "rgb")
    if (has("emissiveColor")) wire("color3f", "emissiveColor", "luz", "rgb")
    else if (glow.some((v: number) => v > 0)) line(`color3f inputs:emissiveColor = ${tup(glow)}`)
    if (clear > 0 || (m.alphaMode === "BLEND" && c[3] < 1)) line(`float inputs:opacity = ${f(Math.max(0.05, clear > 0 ? 1 - clear : c[3]))}`)
    if (m.extensions?.KHR_materials_ior) line(`float inputs:ior = ${f(m.extensions.KHR_materials_ior.ior)}`)
    if (coat) (line(`float inputs:clearcoat = ${f(coat.clearcoatFactor ?? 0)}`), line(`float inputs:clearcoatRoughness = ${f(coat.clearcoatRoughnessFactor ?? 0)}`))
    line("token outputs:surface")
    close()
    if (maps.length) { open('def Shader "Sitio"'); line('uniform token info:id = "UsdPrimvarReader_float2"'); line('string inputs:varname = "st"'); line("float2 outputs:result"); close() }
    for (const [n, tex, , , space] of maps) {
      open(`def Shader ${str(n)}`)
      line('uniform token info:id = "UsdUVTexture"')
      line(`asset inputs:file = @${picture(tex.index)}@`)
      line(`float2 inputs:st.connect = <${path}/Sitio.outputs:result>`)
      line(`token inputs:sourceColorSpace = "${space}"`)
      line('token inputs:wrapS = "repeat"'); line('token inputs:wrapT = "repeat"')
      if (n === "normales") (line("float4 inputs:scale = (2, 2, 2, 1)"), line("float4 inputs:bias = (-1, -1, -1, 0)"))
      if (n === "color") line(`float4 inputs:scale = ${tup([c[0], c[1], c[2], 1])}`)
      if (n === "luz") line(`float4 inputs:scale = ${tup([...glow, 1])}`)
      line("float3 outputs:rgb"); line("float outputs:g"); line("float outputs:b")
      close()
    }
    close()
  }

  // ---- mallas
  /** Escribe una malla. `skel`: la ruta del esqueleto que la dobla, y `place`, qué número tiene ahí cada hueso. Devuelve los nombres de sus gestos. */
  const mesh = (mi: number, where: string, label: string, skel: string | null, place?: ReadonlyMap<number, number>): string[] => {
    const prims = g.prims(mi), M = json.meshes[mi], P: number[] = [], N: number[] = [], U: number[] = [], counts: number[] = [], idx: number[] = [], J: number[] = [], W: number[] = [], known = new Map<string, number>(), faces = new Map<number, number[]>(), moved: number[][] = (M.primitives[0].targets ?? []).map(() => []), textured = prims.some((q) => q.U)
    for (const q of prims) {
      const at = Array.from({ length: q.P.length / 3 }, (_, v) => {
        const own = [q.P[v * 3], q.P[v * 3 + 1], q.P[v * 3 + 2], ...(q.J && q.W ? [0, 1, 2, 3].flatMap((k) => [q.J![v * 4 + k], Math.round(q.W![v * 4 + k] * 1e4)]) : []), ...q.moves.flatMap((d) => [d[v * 3], d[v * 3 + 1], d[v * 3 + 2]])], key = own.join()
        let i = known.get(key)
        if (i === undefined) { known.set(key, (i = P.length / 3)); P.push(own[0], own[1], own[2]); if (q.J && q.W) for (let k = 0; k < 4; k++) (J.push(place?.get(q.J[v * 4 + k]) ?? 0), W.push(q.W[v * 4 + k])); q.moves.forEach((d, k) => { if (Math.hypot(d[v * 3], d[v * 3 + 1], d[v * 3 + 2]) > 1e-9) moved[k].push(i!, d[v * 3], d[v * 3 + 1], d[v * 3 + 2]) }) }
        return i
      })
      for (const loop of q.loops) {
        const m = q.material ?? -1
        if (!faces.has(m)) faces.set(m, [])
        faces.get(m)!.push(counts.length)
        counts.push(loop.length)
        for (const v of loop) { idx.push(at[v]); if (q.N) N.push(q.N[v * 3], q.N[v * 3 + 1], q.N[v * 3 + 2]); if (textured) U.push(q.U ? q.U[v * 2] : 0, q.U ? 1 - q.U[v * 2 + 1] : 0) }
      }
    }
    const lo = [0, 1, 2].map((c) => P.reduce((m, v, i) => (i % 3 === c && v < m ? v : m), Infinity)), hi = [0, 1, 2].map((c) => P.reduce((m, v, i) => (i % 3 === c && v > m ? v : m), -Infinity)), name = named(where, label), path = `${where}/${name}`, bones = J.length > 0, one = faces.size === 1 ? [...faces.keys()][0] : null
    if (skel && !bones) for (let i = 0; i < P.length / 3; i++) (J.push(0, 0, 0, 0), W.push(1, 0, 0, 0))
    open(`def Mesh ${str(name)}`, [`prepend apiSchemas = ["MaterialBindingAPI"${skel ? ', "SkelBindingAPI"' : ""}]`])
    line('uniform token subdivisionScheme = "none"'); line("uniform bool doubleSided = 1")
    line(`float3[] extent = [${tup(lo)}, ${tup(hi)}]`)
    line(`point3f[] points = ${many(P, 3)}`); line(`int[] faceVertexCounts = ${many(counts, 1)}`); line(`int[] faceVertexIndices = ${many(idx, 1)}`)
    if (N.length) noted(`normal3f[] normals = ${many(N, 3)}`, 'interpolation = "faceVarying"')
    if (textured) noted(`texCoord2f[] primvars:st = ${many(U, 2)}`, 'interpolation = "faceVarying"')
    if (one !== null && one >= 0) line(`rel material:binding = </Escena/Materiales/${names[one]}>`)
    const gestures = moved.map((_, k) => named(`${path}#`, M.extras?.targetNames?.[k] ?? `gesto_${k + 1}`))
    if (skel) {
      line(`rel skel:skeleton = <${skel}>`); line(`matrix4d primvars:skel:geomBindTransform = ${mat(m4.identity())}`)
      for (const [kind, prop, list] of [["int[]", "jointIndices", J], ["float[]", "jointWeights", W]] as const) noted(`${kind} primvars:skel:${prop} = ${many(list, 1)}`, "elementSize = 4", 'interpolation = "vertex"')
      if (gestures.length) (line(`uniform token[] skel:blendShapes = [${gestures.map(str).join(", ")}]`), line(`rel skel:blendShapeTargets = [${gestures.map((x) => `<${path}/${x}>`).join(", ")}]`))
    }
    if (one === null) for (const [m, list] of faces) {
      if (m < 0) continue
      open(`def GeomSubset ${str(named(path, `parte_${names[m]}`))}`, ['prepend apiSchemas = ["MaterialBindingAPI"]'])
      line('uniform token elementType = "face"'); line('uniform token familyName = "materialBind"'); line(`int[] indices = ${many(list, 1)}`); line(`rel material:binding = </Escena/Materiales/${names[m]}>`)
      close()
    }
    gestures.forEach((x, k) => {
      const list = moved[k]
      open(`def BlendShape ${str(x)}`)
      line(`uniform vector3f[] offsets = ${many(list.filter((_, i) => i % 4), 3)}`); line(`uniform int[] pointIndices = ${many(list.filter((_, i) => i % 4 === 0), 1)}`)
      close()
    })
    close()
    return gestures
  }
  /** Un esqueleto con lo que dobla. Sin huesos, uno quieto: en USD los gestos también cuelgan de un esqueleto. */
  const body = (where: string, label: string, skin: any | null, worn: number[]): void => {
    const name = named(where, label), path = `${where}/${name}`, joints: number[] = skin?.joints ?? [], slot = new Map(joints.map((j, k) => [j, k])), route = (j: number): string => { const own = segment.get(j)!; return slot.has(up[j]) ? `${route(up[j])}/${own}` : own }, segment = new Map(joints.map((j) => [j, named(`${path}#${up[j]}`, nodes[j].name ?? `hueso_${j}`)]))
    const paths = joints.length ? joints.map(route) : ["quieto"], inverse = skin ? g.list(skin.inverseBindMatrices) : null, home = joints.length ? joints.map((_, k) => m4.invert(Array.from(inverse!.subarray(k * 16, k * 16 + 16)) as Mat4)) : [m4.identity()], rest = joints.length ? joints.map((j) => { const l = g.local(j); return matrixOf(l.t, l.q, l.s) }) : [m4.identity()]
    // Los huesos tienen que ir de padres a hijos
    const order = paths.map((_, i) => i).sort((x, y) => paths[x].split("/").length - paths[y].split("/").length || x - y), place = new Map(order.map((o, i) => [o, i]))
    open(`def SkelRoot ${str(name)}`, ['prepend apiSchemas = ["SkelBindingAPI"]'])
    const gestures: { node: number; names: string[] }[] = worn.map((i) => ({ node: i, names: mesh(nodes[i].mesh, path, nodes[i].name ?? "malla", `${path}/Huesos`, place) }))
    const all = [...new Set(gestures.flatMap((x) => x.names))], mine = order.map((o) => joints[o]), moving = mine.some((j) => j !== undefined && by.has(j)) || gestures.some((x) => by.get(x.node)?.weights), still = gestures.some((x) => (json.meshes[nodes[x.node].mesh].weights ?? []).some((w: number) => w))
    open('def Skeleton "Huesos"', ['prepend apiSchemas = ["SkelBindingAPI"]'])
    line(`uniform token[] joints = [${order.map((o) => str(paths[o])).join(", ")}]`)
    line(`uniform matrix4d[] bindTransforms = [${order.map((o) => mat(home[o])).join(", ")}]`); line(`uniform matrix4d[] restTransforms = [${order.map((o) => mat(rest[o])).join(", ")}]`)
    if (moving || still) line(`rel skel:animationSource = <${path}/Huesos/Movimiento>`)
    if (moving || still) {
      open('def SkelAnimation "Movimiento"')
      line(`uniform token[] joints = [${order.map((o) => str(paths[o])).join(", ")}]`)
      const parts = (t: number): { t: number[][]; q: number[][]; s: number[][] } => { const L = mine.map((j) => { if (j === undefined) return { t: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }; const l = g.local(j), m = by.get(j) ?? {}; return { t: m.translation ? valueAt(m.translation, t) : l.t, q: m.rotation ? valueAt(m.rotation, t) : l.q, s: m.scale ? valueAt(m.scale, t) : l.s } }); return { t: L.map((x) => x.t), q: L.map((x) => x.q), s: L.map((x) => x.s) } }
      const frames = moving ? Array.from({ length: Math.ceil(end * FPS - 1e-6) + 1 }, (_, i) => Math.min(end, i / FPS)) : [0], rows = frames.map(parts), put = (kind: string, prop: string, write: (i: number) => string): void => { if (frames.length === 1) return line(`${kind} ${prop} = ${write(0)}`); timed(`${kind} ${prop}`); frames.forEach((t, i) => line(`${f(t * FPS)}: ${write(i)},`)); close() }
      put("float3[]", "translations", (i) => `[${rows[i].t.map(tup).join(", ")}]`); put("quatf[]", "rotations", (i) => `[${rows[i].q.map(quat).join(", ")}]`); put("half3[]", "scales", (i) => `[${rows[i].s.map(tup).join(", ")}]`)
      if (all.length) {
        line(`uniform token[] blendShapes = [${all.map(str).join(", ")}]`)
        put("float[]", "blendShapeWeights", (i) => many(all.map((x) => { for (const y of gestures) { const k = y.names.indexOf(x); if (k < 0) continue; const w = by.get(y.node)?.weights; return w ? valueAt(w, frames[i])[k] : json.meshes[nodes[y.node].mesh].weights?.[k] ?? 0 } return 0 }), 1))
      }
      close()
    }
    close()
    close()
  }

  // ---- los nodos
  const bone = new Set<number>((json.skins ?? []).flatMap((s: any) => s.joints)), bodies = new Map<number, { skin: any; worn: number[] }[]>()
  nodes.forEach((x, i) => {
    if (x.skin === undefined) return
    const skin = json.skins[x.skin], first = skin.joints.find((j: number) => !skin.joints.includes(up[j])), at = up[first], list = bodies.get(at) ?? [], same = list.find((b) => b.skin === skin)
    if (same) same.worn.push(i)
    else list.push({ skin, worn: [i] })
    bodies.set(at, list)
  })
  const node = (i: number, where: string, loose = false): void => {
    const x = nodes[i], lamp = x.extensions?.KHR_lights_punctual ? json.extensions.KHR_lights_punctual.lights[x.extensions.KHR_lights_punctual.light] : null, cam = x.camera !== undefined ? json.cameras[x.camera] : null, name = named(where, x.name ?? `nodo_${i}`), path = `${where}/${name}`
    if (x.skin !== undefined) { taken.get(where)!.delete(name); return kids(i, where) }
    open(`def ${cam ? "Camera" : lamp ? (lamp.type === "directional" ? "DistantLight" : lamp.extras?.kulture?.type === "area" ? "RectLight" : "SphereLight") : "Xform"} ${str(name)}`, lamp?.type === "spot" && lamp.extras?.kulture?.type !== "area" ? ['prepend apiSchemas = ["ShapingAPI"]'] : [])
    if (loose) {
      // Cuelga de un hueso, y en USD de un hueso no cuelga nada: se le dice dónde está en cada fotograma
      line(`matrix4d xformOp:transform = ${mat(worldAt(i, 0))}`)
      if (end > 0) { timed("matrix4d xformOp:transform"); for (let k = 0; k <= Math.ceil(end * FPS); k++) line(`${k}: ${mat(worldAt(i, Math.min(end, k / FPS)))},`); close() }
      line('uniform token[] xformOpOrder = ["xformOp:transform"]')
    } else pose(i)
    if (cam) {
      // La focal y el fotograma van en décimas de la unidad de la escena: aquí, decímetros
      const o = cam.orthographic, r = cam.perspective?.aspectRatio ?? (o ? o.xmag / o.ymag : 16 / 9), wide = 0.36
      line(`float2 clippingRange = (${f(cam.perspective?.znear ?? 0.01)}, 10000)`)
      if (o) (line('token projection = "orthographic"'), line(`float horizontalAperture = ${f(20 * o.xmag)}`), line(`float verticalAperture = ${f(20 * o.ymag)}`))
      else (line(`float focalLength = ${f(wide / r / 2 / Math.tan(cam.perspective.yfov / 2))}`), line(`float horizontalAperture = ${f(wide)}`), line(`float verticalAperture = ${f(wide / r)}`))
    }
    if (lamp) {
      line(`color3f inputs:color = ${tup(lamp.color ?? [1, 1, 1])}`)
      const own = lamp.extras?.kulture ?? {}
      line("bool inputs:normalize = 1")
      if (lamp.type === "directional") (line(`float inputs:angle = ${f(own.angle ?? 0.53)}`), line(`float inputs:intensity = ${f(lamp.intensity / 683)}`))
      else if (own.type === "area") (line(`float inputs:width = ${f(own.size[0])}`), line(`float inputs:height = ${f(own.size[1])}`), line(`float inputs:intensity = ${f(lamp.intensity / 683)}`))
      else (line(`float inputs:radius = ${f(own.radius ?? 0.05)}`), line(`float inputs:intensity = ${f(lamp.intensity / 683 / 0.25)}`))
      if (lamp.type === "spot" && own.type !== "area") (line(`float inputs:shaping:cone:angle = ${f(lamp.spot.outerConeAngle / DEG)}`), line(`float inputs:shaping:cone:softness = ${f(1 - (lamp.spot.innerConeAngle ?? 0) / lamp.spot.outerConeAngle)}`))
    }
    if (x.mesh !== undefined) { if (json.meshes[x.mesh].weights) body(path, "Gestos", null, [i]); else mesh(x.mesh, path, x.name ?? "malla", null) }
    for (const b of bodies.get(i) ?? []) body(path, "Cuerpo", b.skin, b.worn)
    kids(i, path)
    close()
  }, kids = (i: number, where: string): void => { for (const c of nodes[i].children ?? []) if (!bone.has(c)) node(c, where) }
  // La cabecera
  out.push("#usda 1.0", "(", '    defaultPrim = "Escena"', '    upAxis = "Y"', "    metersPerUnit = 1", ...(end > 0 ? ["    startTimeCode = 0", `    endTimeCode = ${f(Math.ceil(end * FPS - 1e-6))}`, `    timeCodesPerSecond = ${FPS}`, `    framesPerSecond = ${FPS}`] : []), '    doc = "Kulture"', ")", "")
  open('def Xform "Escena"', ['kind = "component"'])
  for (const i of json.scenes[0].nodes) if (!bone.has(i)) node(i, "/Escena")
  // Lo que lleva un hueso en la mano, suelto; y un esqueleto que no cuelga de nada
  nodes.forEach((_, i) => { if (!bone.has(i) && up[i] >= 0 && bone.has(up[i])) node(i, "/Escena", true) })
  for (const b of bodies.get(-1) ?? []) body("/Escena", "Cuerpo", b.skin, b.worn)
  if (names.length) { open('def Scope "Materiales"'); (json.materials as any[]).forEach((m, i) => paint(m, names[i])); close() }
  close()
  return zipped([{ name: "escena.usda", data: Buffer.from(`${out.join("\n")}\n`) }, ...files])
}
