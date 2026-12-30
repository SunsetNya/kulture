// fluid.sea: un mar entero en una orden, con su malla (fina donde se mira y ancha hasta el horizonte), sus olas (src/mesh/sea.ts), su agua y su espuma.

import { type Vec3, r3, sig } from "../math/vec.ts"
import { worldBox, worldMatrix } from "../core/doc.ts"
import { defineOp, runOp } from "../core/ops.ts"
import { KultureError } from "../core/errors.ts"
import { S } from "../core/schema.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { type Sea, seaAt, seaMark, seaOn, spectrumOf } from "../mesh/sea.ts"

/** Cómo es el agua: lo hondo, por donde pasa la luz en las crestas, y lo rugosa que se ve. */
const LOOKS = {
  ocean: { deep: "#04222f", crest: "#1c6a70", rough: 0.07 },
  tropical: { deep: "#04586b", crest: "#3fc4bd", rough: 0.05 },
  storm: { deep: "#0d1b20", crest: "#3a5c5c", rough: 0.11 },
  lake: { deep: "#0c2620", crest: "#2c5b46", rough: 0.05 },
} as const

/** Una rejilla con los puntos más juntos en el centro: `finest` metros ahí, y de ahí al borde cada vez más separados. */
function grid(size: number, n: number, finest: number, center: readonly number[]): PolyMesh {
  const half = size / 2, even = size / n
  let a = 1e-3
  // Lo que se curva la separación para que en el centro mida lo que se pide
  if (finest < even * 0.98) { let lo = 1e-3, hi = 30; for (let i = 0; i < 60; i++) { a = (lo + hi) / 2; if ((half * a * 2) / Math.sinh(a) / n > finest) lo = a; else hi = a } }
  const at = Float64Array.from({ length: n + 1 }, (_, i) => (half * Math.sinh(a * ((2 * i) / n - 1))) / Math.sinh(a)), m = n + 1, P = new Float64Array(m * m * 3), FV = new Int32Array(n * n * 4), nf = n * n
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { P[(j * m + i) * 3] = at[i] + center[0]; P[(j * m + i) * 3 + 1] = at[j] + center[1] }
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o += 4) { const v = j * m + i; FV[o] = v; FV[o + 1] = v + 1; FV[o + 2] = v + m + 1; FV[o + 3] = v + m }
  return new PolyMesh(P, Int32Array.from({ length: nf + 1 }, (_, i) => i * 4), FV, new Uint16Array(nf).fill(1), new Uint16Array(nf), ["", "surface"])
}

defineOp({
  name: "fluid.sea",
  label: "Poner el mar",
  summary:
    "El mar, o un lago, con olas de verdad: miles a la vez, con la fuerza que da el viento a cada tamaño, crestas afiladas y espuma donde rompen, que se queda un rato. Se mueve solo y se repite sin que se note (`loop`). La malla es fina donde mira la cámara y llega hasta lejos. Trae su material; el cielo se pone aparte (scene.environment { preset: 'sky' }). Para que algo flote en él, fluid.float; para agua en un vaso, fluid.fill.",
  params: {
    name: S.str("Nombre.", { default: "mar" }),
    wind: S.num("Viento, en m/s: 3, rizada; 7, marejadilla; 12, marejada con borreguillos; 20, temporal.", { default: 8, min: 0.5, max: 45 }),
    toward: S.num("Hacia dónde van las olas, en grados: 0, hacia +X; 90, hacia +Y; 270, hacia quien mira de frente.", { default: 250 }),
    look: S.enum(Object.keys(LOOKS), "El agua: ocean, azul hondo; tropical, turquesa; storm, gris; lake, verde.", { default: "ocean" }),
    size: S.num("Lado de lo que se hace, en metros.", { default: 3000, min: 1, max: 20000 }),
    at: S.vec3("Dónde está el centro y a qué altura queda el agua. Sin él, a la altura 0 y con lo fino delante de la cámara.", { optional: true }),
    height: S.num("Altura de las olas grandes, en metros; sin ella, la que levanta ese viento.", { optional: true, min: 0, max: 40 }),
    length: S.num("De cresta a cresta en las grandes, en metros; sin ella, la que toca.", { optional: true, min: 0.05, max: 2000 }),
    depth: S.num("Fondo, en metros: con poco, las olas van despacio y se empinan.", { default: 200, min: 0.05 }),
    chop: S.num("Crestas: 0, redondas; 1, como en el mar; más, muy picudas.", { default: 1, min: 0, max: 2 }),
    foam: S.num("Espuma: 0, nada; 1, la que toca con ese viento; 3, mucha.", { default: 1, min: 0, max: 6 }),
    loop: S.num("Cada cuántos segundos se repite.", { default: 24, min: 1, max: 600 }),
    speed: S.num("1, a su paso; 0.5, a cámara lenta; 0, quieto.", { default: 1, min: 0, max: 20 }),
    detail: S.int("Cuadros de la malla.", { default: 250000, min: 400, max: 1000000 }),
    finest: S.num("Lo que mide un cuadro donde más finos son, en metros. Sin él, según las olas.", { optional: true, min: 1e-4 }),
    seed: S.int("Otro mar parecido.", { default: 1 }),
  },
  examples: [{ wind: 10, look: "ocean" }, { name: "cala", wind: 4, look: "tropical", depth: 6, size: 200 }],
  run(tx, p) {
    const look = LOOKS[p.look as keyof typeof LOOKS], n = Math.round(Math.sqrt(p.detail)), z = p.at?.[2] ?? 0, cam = tx.scene.camera ? tx.state.objects.get(tx.scene.camera) : undefined
    let center = [p.at?.[0] ?? 0, p.at?.[1] ?? 0]
    if (!p.at && cam?.camera) {
      // Lo fino, delante de la cámara: a unas cuantas alturas de donde está
      const w = worldMatrix(tx.state, cam), eye = [w[12], w[13], w[14]], ahead: Vec3 = [-w[8], -w[9], 0], l = Math.hypot(ahead[0], ahead[1]) || 1, far = Math.min(p.size * 0.2, 3 * Math.max(0.5, Math.abs(eye[2] - z)))
      center = [eye[0] + (ahead[0] / l) * far, eye[1] + (ahead[1] / l) * far]
    }
    const { foam, chop, depth, loop, seed, wind, toward } = p, sea: Sea = { wind, toward, depth, chop, foam, loop, seed, time: 0, ...(p.height !== undefined ? { height: p.height } : {}), ...(p.length !== undefined ? { length: p.length } : {}) }, { tall, long } = spectrumOf(sea)
    const finest = p.finest ?? Math.max(0.01, Math.min(0.16, long / 90)), mesh = grid(p.size, n, finest, center)
    if (tx.materials.has(`${p.name}-agua`)) throw new KultureError("exists", `Ya hay un material "${p.name}-agua".`, { path: "name", hint: "Pon otro nombre." })
    const o = tx.add({ name: p.name, kind: "mesh", mesh, smooth: 180, t: [0, 0, z] }), material = `${o.id}-agua`
    runOp(tx, tx.state, { op: "modifier.add", target: o.id, type: "sea", ...sea, speed: p.speed }, "fluid.sea")
    // Lo que rizan las olas que ya no caben en la malla: un relieve muy fino, alargado de través al viento
    const ripple = Math.max(0.04, Math.min(0.35, finest * 1.6)), a = (toward * Math.PI) / 180, across: Vec3 = [-Math.sin(a), Math.cos(a), 0], lace = Math.max(0.12, Math.min(0.9, long / 130))
    runOp(tx, tx.state, { op: "material.create", name: material, color: look.deep, roughness: look.rough, ior: 1.33, metallic: 0, layers: [
      { name: "rizado", mask: { noise: { size: ripple, octaves: 5, stretch: 1.5, along: across } }, set: { height: ripple * 0.03 * Math.min(1.3, 0.3 + wind / 14) } },
      { name: "cresta", mask: { mark: "cresta" }, set: { color: look.crest }, amount: 0.85 },
      ...(foam > 0 ? [
        // Al irse queda un encaje de burbujas; donde acaba de romper, blanco y con cuerpo
        { name: "encaje", mask: { and: [{ mark: "espuma", levels: [0.03, 0.55] }, { noise: { size: lace * 0.55, octaves: 5, type: "ridged", warp: 1.2 }, levels: [0.45, 0.8] }] }, set: { color: "#c3d6d8", roughness: 0.55 }, amount: 0.8 },
        { name: "espuma", mask: { and: [{ mark: "espuma", levels: [0.3, 0.85], breakup: 0.9, breakupSize: lace * 0.45 }, { noise: { size: lace * 0.14, octaves: 4 }, levels: [0.22, 0.52] }] }, set: { color: "#eef4f4", roughness: 0.9, height: 0.015 } },
      ] : []),
    ] }, "fluid.sea")
    runOp(tx, tx.state, { op: "material.assign", target: o.id, material }, "fluid.sea")
    const F = foam > 0 ? seaMark(seaOn(mesh, sea), sea, "espuma") : null, white = F ? F.reduce((s, x) => s + (x > 0.3 ? 1 : 0), 0) / F.length : 0
    tx.focus(o.id)
    if (!(loop * p.speed > 0)) tx.warnings.push("fluid.sea: con `speed: 0` el mar se queda quieto.")
    return { id: o.id, material, waves: { height: sig(tall), length: sig(long) }, white: `${Math.round(white * 1000) / 10} %`, faces: mesh.nf, finest: sig(finest), loop }
  },
})

/** Lo que ondula el agua bajo una cosa: la altura media y cuánto se inclina, con lo que pesa y lo que mide haciéndole de freno. */
defineOp({
  name: "fluid.float",
  label: "Hacer flotar",
  summary: "Pone algo a flotar en un mar (fluid.sea): sube y baja con las olas y cabecea, más despacio cuanto más grande es. Se repite con el mar. Se queda donde está, a la altura del agua: `sink` dice cuánto se hunde.",
  params: {
    target: S.ref("Lo que flota: un objeto o un grupo."),
    on: S.ref("El mar."),
    sink: S.num("Cuánto se hunde, en metros, desde su punto más bajo. Sin él, un tercio de su altura.", { optional: true }),
    calm: S.num("0, sigue cada ola; 1, como pesa y mide; 3, casi ni se inmuta.", { default: 1, min: 0, max: 10 }),
  },
  examples: [{ target: "barca", on: "mar" }],
  run(tx, p) {
    const sea = tx.meshObj(p.on), m = sea.modifiers.find((x) => x.type === "sea"), o = tx.obj(p.target)
    if (m?.type !== "sea") throw new KultureError("bad_params", `"${sea.id}" no es un mar.`, { path: "on", hint: "fluid.sea lo pone; en una malla ya hecha, modifier.add { type: 'sea' }." })
    const what = `modifiers.${m.name ?? "sea"}.time`, rate = Number(/time \* ([\d.e-]+)/.exec(sea.motion?.drives?.[what]?.text ?? "")?.[1] ?? 0)
    if (!(rate > 0)) throw new KultureError("no_effect", `"${sea.id}" está quieto: no hay olas que mover.`, { path: "on", hint: "modifier.update { target, type: 'sea', speed: 1 }." })
    const b = worldBox(tx.state, o), w = worldMatrix(tx.state, sea), size: Vec3 = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]], cx = (b.min[0] + b.max[0]) / 2 - w[12], cy = (b.min[1] + b.max[1]) / 2 - w[13]
    if (!(size[2] > 0)) throw new KultureError("no_effect", `"${o.id}" no tiene tamaño.`, { path: "target" })
    const sink = p.sink ?? size[2] / 3, rx = Math.max(size[0], 0.02) / 2, ry = Math.max(size[1], 0.02) / 2, turn = m.loop / rate, n = Math.max(24, Math.min(720, Math.round(turn * 10))), raw: number[][] = []
    for (let i = 0; i < n; i++) {
      const t = (m.loop * i) / n
      let h = 0, a = 0, c = 0
      // Nueve puntos de lo que ocupa: su plano es lo que la sostiene
      for (const x of [-0.7, 0, 0.7]) for (const y of [-0.7, 0, 0.7]) { const z = seaAt(m, cx + x * rx, cy + y * ry, Math.min(rx, ry), t)[2]; h += z / 9; a += (z * x) / (6 * 0.49 * rx); c += (z * y) / (6 * 0.49 * ry) }
      raw.push([h, a, c])
    }
    // No sigue lo que ondula más deprisa de lo que ella puede subir y bajar: un promedio alrededor de cada instante, sin retraso y cerrando el bucle
    const own = 2 * Math.PI * Math.sqrt(Math.max(sink, 0.01) / 9.81) * p.calm, wide = Math.min(n / 3, ((own * 0.35) / turn) * n), smooth = raw.map((_, i) => { const s = [0, 0, 0]; let k = 0; for (let d = -Math.ceil(2.5 * wide); d <= Math.ceil(2.5 * wide); d++) { const g = wide > 0.05 ? Math.exp(-0.5 * (d / wide) ** 2) : d ? 0 : 1, q = raw[(i + d + 3 * n) % n]; k += g; for (let c = 0; c < 3; c++) s[c] += q[c] * g } return s.map((x) => x / k) })
    const lift = w[14] + smooth[0][0] - sink - b.min[2], deg = 180 / Math.PI, base = [o.t[0], o.t[1], o.t[2] + lift], r = o.r
    tx.update(o.id, { t: base as Vec3 })
    runOp(tx, tx.state, { op: "anim.keys", target: o.id, clip: "flotar", loop: true, keys: [...smooth, smooth[0]].map((q, i) => ({ time: Math.round(((turn * i) / n) * 1e4) / 1e4, position: [base[0], base[1], r3(base[2] + q[0] - smooth[0][0])], rotation: [r3(r[0] + Math.atan(q[2]) * deg), r3(r[1] - Math.atan(q[1]) * deg), r[2]], ease: "linear" })) }, "fluid.float")
    tx.focus(o.id)
    const up = smooth.map((q) => q[0])
    return { id: o.id, on: sea.id, rises: sig(Math.max(...up) - Math.min(...up)), tilts: `${Math.round(Math.max(...smooth.map((q) => Math.hypot(q[1], q[2]))) * deg)}°`, loop: sig(turn) }
  },
})
