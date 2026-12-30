// camera.track: la cámara que rodó un vídeo, sacada del propio vídeo (src/track/). Se siguen cientos de puntos, se deduce de ellos por dónde fue y con qué focal, y se
// pone la escena de pie: el suelo en z = 0, los metros de verdad y el vídeo detrás. Lo que se ponga ahora en la escena está puesto en el vídeo.

import { type Mat4, type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { defineOp, runOp } from "../core/ops.ts"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { S } from "../core/schema.ts"
import { DEFAULT_CAMERA, SENSOR } from "../core/scene.ts"
import { readImage } from "../io/image.ts"
import { readFileSync } from "node:fs"
import { locate } from "../tex/photos.ts"
import { findReel } from "../tex/reel.ts"
import { frameFile } from "../tex/footage.ts"
import type { Footage } from "../tex/types.ts"
import { resize } from "../video/fit.ts"
import { type Track, trackAll } from "../track/points.ts"
import { type Pose, type Solved, solveCamera } from "../track/solve.ts"

/** El lado mayor con el que se trabaja: más grande tarda más y no acierta más. */
const SIDE = 960, MOST = 1200

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
/** Una dirección de la imagen de una cámara, en los ejes del vídeo. */
const cast = ({ R }: Pose, a: number, b: number): Vec3 => v3.norm([R[0] * a + R[3] * b + R[6], R[1] * a + R[4] * b + R[7], R[2] * a + R[5] * b + R[8]])
const seat = ({ R, t }: Pose): Vec3 => [-(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]), -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]), -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2])]

type Ground = { n: Vec3; d: number; many: number }
/** El plano que pasa mejor por unos puntos. */
function planeOf(P: readonly Vec3[], up: Vec3): Ground | null {
  if (P.length < 3) return null
  const c = v3.scale(P.reduce((a, p) => v3.add(a, p), [0, 0, 0] as Vec3), 1 / P.length)
  // Como una altura sobre dos ejes tumbados: el suelo nunca está de canto
  const x = v3.norm(v3.cross(Math.abs(up[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], up)), y = v3.cross(up, x)
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0
  for (const p of P) { const d = v3.sub(p, c), a = dot(d, x), b = dot(d, y), z = dot(d, up); xx += a * a; xy += a * b; yy += b * b; xz += a * z; yz += b * z }
  const det = xx * yy - xy * xy
  if (!(det > 1e-12)) return null
  const a = (xz * yy - yz * xy) / det, b = (yz * xx - xz * xy) / det, n = v3.norm(v3.sub(v3.sub(up, v3.scale(x, a)), v3.scale(y, b)))
  return { n, d: dot(n, c), many: P.length }
}
const dice = (): (() => number) => { let seed = 1; return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 } }
/** Las paredes: hasta dos planos de pie con muchos puntos. Lo que da de cara se sigue mejor que el suelo, que se ve de refilón, y el suelo le es perpendicular. */
function wallsIn(points: readonly Vec3[], up: Vec3, eye: Vec3): Vec3[] {
  const out: Vec3[] = [], rnd = dice()
  let left = [...points]
  for (let turn = 0; turn < 3 && out.length < 2; turn++) {
    let best: { n: Vec3; d: number; many: number } | null = null
    for (let i = 0; i < 500 && left.length >= 12; i++) {
      const [a, b, c] = [0, 1, 2].map(() => left[Math.floor(rnd() * left.length)]), q = v3.cross(v3.sub(b, a), v3.sub(c, a)), l = v3.len(q)
      if (l < 1e-9) continue
      const n = v3.scale(q, 1 / l), d = dot(n, a)
      let many = 0
      for (const p of left) if (Math.abs(dot(n, p) - d) < 0.005 * v3.dist(p, eye)) many++
      if (!best || many > best.many) best = { n, d, many }
    }
    if (!best || best.many < Math.max(14, 0.12 * points.length)) break
    const { n, d } = best, mine = left.filter((p) => Math.abs(dot(n, p) - d) < 0.005 * v3.dist(p, eye)), fine = planeOf(mine, n)?.n ?? n
    left = left.filter((p) => Math.abs(dot(n, p) - d) >= 0.01 * v3.dist(p, eye))
    if (Math.abs(dot(fine, up)) < 0.6 && out.every((w) => Math.abs(dot(w, fine)) < 0.5)) out.push(fine)
  }
  return out
}
/**
 * El suelo: el plano con más puntos que no tenga nada debajo, que es lo que distingue a un suelo de una mesa y de un plano que casa por casualidad. Quien rueda
 * tuerce poco la cámara hacia los lados (`side`, su derecha), pero la inclina hacia abajo lo que haga falta. Si hay paredes, perpendicular a ellas.
 */
function groundIn(points: readonly Vec3[], up: Vec3, side: Vec3, eye: Vec3): Ground | null {
  const walls = wallsIn(points, up, eye), free = groundBy(points, up, side, eye, [])
  if (!walls.length) return free
  const square = groundBy(points, up, side, eye, walls)
  return square && (!free || square.many >= 0.3 * free.many) ? square : free
}
function groundBy(points: readonly Vec3[], up: Vec3, side: Vec3, eye: Vec3, walls: readonly Vec3[]): Ground | null {
  let best: Ground | null = null, value = 0
  const rnd = dice(), near = (g: { n: Vec3; d: number }, tol: number): Vec3[] => points.filter((p) => Math.abs(dot(g.n, p) - g.d) < tol * v3.dist(p, eye)), upward = (n: Vec3): Vec3 => (dot(n, up) < 0 ? v3.scale(n, -1) : n), known = walls.length > 1 ? upward(v3.norm(v3.cross(walls[0], walls[1]))) : null
  for (let i = 0; i < 900 && points.length >= 8; i++) {
    const [a, b, c] = [0, 1, 2].map(() => points[Math.floor(rnd() * points.length)]), q = known ?? v3.cross(v3.sub(b, a), walls.length ? walls[0] : v3.sub(c, a)), l = v3.len(q)
    if (l < 1e-9) continue
    const n = upward(v3.scale(q, 1 / l)), d = dot(n, a), high = dot(n, eye) - d
    if (dot(n, up) < 0.5 || Math.abs(dot(n, side)) > 0.14 || high <= 0) continue
    let many = 0, under = 0
    for (const p of points) { const h = dot(n, p) - d, tol = 0.012 * v3.dist(p, eye); if (Math.abs(h) < tol) many++; else if (h < -2 * tol) under++ }
    const v = many - 2 * under
    if (v > value) (value = v), (best = { n, d, many })
  }
  if (!best || best.many < Math.max(8, 0.03 * points.length)) return null
  // Cada vez más ceñido: con lo que casi está en él se encuentra, y con lo que está se clava
  for (const tol of [0.012, 0.008, 0.005, 0.0035, 0.0025, 0.0025]) {
    const mine = near(best, tol)
    if (mine.length < 5) break
    let { n } = best
    if (!known) { const g = planeOf(mine, n); if (!g || dot(g.n, up) < 0.45) break; n = walls.length ? v3.norm(v3.sub(g.n, v3.scale(walls[0], dot(g.n, walls[0])))) : g.n }
    best = { n, d: median(mine.map((p) => dot(n, p))), many: mine.length }
  }
  return best
}

defineOp({
  name: "camera.track",
  label: "Sacar la cámara de un vídeo",
  summary:
    "Mete la escena en un vídeo real: sigue cientos de puntos del vídeo, deduce por dónde fue la cámara y con qué focal, y deja una cámara animada que hace lo mismo, con el suelo del vídeo en z = 0 y en metros. Lo que pongas en el suelo se queda clavado en él. Luego, scene.set { floor: 'shadow' } y render { video: true, background: 'photo' } lo ruedan encima del vídeo. Devuelve sitios del vídeo (`points`) con su punto en la escena.",
  params: {
    video: S.str("El vídeo: un archivo de proyectos/ o una carpeta con sus fotogramas numerados."),
    name: S.str("Nombre de la cámara.", { default: "camara" }),
    from: S.num("Desde qué segundo del vídeo.", { default: 0, min: 0 }),
    to: S.num("Hasta qué segundo del vídeo (por defecto, el final).", { optional: true, min: 0 }),
    start: S.num("En qué segundo de la escena empieza.", { default: 0, min: 0 }),
    fps: S.num("Si es una carpeta, a cuántos fotogramas por segundo va (24 si no se dice; un vídeo ya lo lleva).", { optional: true, min: 1, max: 240 }),
    lens: S.num("La focal con la que se rodó, en mm de cámara de 35, si se sabe (un móvil: 24 a 28). Sin decirla, se busca.", { optional: true, min: 8, max: 600 }),
    height: S.num("A cuántos metros del suelo estaba la cámara al empezar: con eso se saben todas las medidas (1.6, de pie).", { optional: true, min: 0.01, max: 1000 }),
    measure: S.any("En vez de `height`, algo del suelo que se sepa cuánto mide: { from: [x, y], to: [x, y], metres: 0.6 }, dos puntos del primer fotograma, de 0 a 1.", { optional: true }),
    floor: S.any("Tres o más puntos del primer fotograma que estén en el suelo, [[x, y], …] de 0 a 1, si no lo encuentra solo.", { optional: true }),
    ignore: S.any("Zonas de la imagen que no se miran, porque se mueven solas (una persona, un rótulo): [[izquierda, arriba, derecha, abajo], …] de 0 a 1.", { optional: true }),
  },
  examples: [{ video: "tomas/calle.mp4" }, { video: "tomas/mesa.mp4", lens: 26, measure: { from: [0.31, 0.72], to: [0.52, 0.74], metres: 0.3 } }],
  run(tx, p) {
    // Lo que sale depende de los fotogramas, que están en el disco
    outside()
    const reel = findReel(p.video, "video"), fps = reel.fps ?? p.fps ?? 24, first = Math.round(p.from * fps), last = Math.min(reel.count, p.to === undefined ? reel.count : Math.round(p.to * fps)), count = last - first
    if (count < 8) throw new KultureError("bad_params", `Con ${Math.max(0, count)} fotogramas no se puede saber por dónde va la cámara.`, { path: p.to === undefined ? "from" : "to", hint: `El vídeo dura ${r3(reel.count / fps)} s.` })
    if (count > MOST) throw new KultureError("too_heavy", `Son ${count} fotogramas: de una vez, hasta ${MOST} (${Math.floor(MOST / fps)} s).`, { path: "to", hint: "Di el trozo que hace falta con `from` y `to`." })
    const spot = (v: unknown, path: string): readonly [number, number] => (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && x >= 0 && x <= 1) ? (v as [number, number]) : (() => { throw new KultureError("bad_params", "Un punto de la imagen es [x, y], de 0 a 1 desde la esquina de arriba a la izquierda.", { path, received: v }) })())
    const boxes = ((p.ignore ?? []) as unknown[]).map((b, i) => { if (!Array.isArray(b) || b.length !== 4 || !b.every((x) => typeof x === "number")) throw new KultureError("bad_params", "Una zona es [izquierda, arriba, derecha, abajo], de 0 a 1.", { path: `ignore[${i}]`, received: b }); return b as number[] })
    if (p.floor !== undefined && !(Array.isArray(p.floor) && p.floor.length >= 3)) throw new KultureError("bad_params", "`floor` son tres puntos o más del suelo.", { path: "floor", received: p.floor, example: { floor: [[0.2, 0.8], [0.8, 0.82], [0.5, 0.6]] } })
    if (p.measure !== undefined && (p.height !== undefined || !(p.measure && typeof p.measure === "object" && p.measure.metres > 0))) throw new KultureError("bad_params", "`measure` es { from, to, metres }, y va en vez de `height`.", { path: "measure", received: p.measure })

    let W = 0, H = 0, pixels: [number, number] = [0, 0]
    const name = (k: number): string => frameFile({ ...reel, fps }, first + k), load = (k: number): { w: number; h: number; gray: Float32Array } => {
      const i = readImage(readFileSync(locate(name(k)) ?? name(k)), name(k)), ch = i.channels as 3 | 4, s = Math.min(1, SIDE / Math.max(i.width, i.height)), src = i.bits === 16 ? Uint8Array.from(i.data, (v) => v >> 8) : (i.data as Uint8Array)
      if (k && (i.width !== pixels[0] || i.height !== pixels[1])) throw new KultureError("bad_params", `"${name(k)}" no mide lo mismo que el primero.`, { path: "video" })
      if (!k) (pixels = [i.width, i.height]), (W = Math.round(i.width * s)), (H = Math.round(i.height * s))
      const px = s < 1 ? resize(src, i.width, i.height, ch, W, H) : src, gray = new Float32Array(W * H)
      for (let q = 0, o = 0; q < gray.length; q++, o += ch) gray[q] = 0.2126 * px[o] + 0.7152 * px[o + (ch > 2 ? 1 : 0)] + 0.0722 * px[o + (ch > 2 ? 2 : 0)]
      return { w: W, h: H, gray }
    }
    const { tracks } = trackAll(count, load, 320, boxes.length ? (_k, x, y) => !boxes.some(([a, b, c, d]) => x > a * W && x < c * W && y > b * H && y < d * H) : undefined)
    const long = Math.max(W, H), sure = tracks.filter((t: Track) => t.x.length >= Math.min(12, count * 0.5)).length
    if (sure < 24) throw new KultureError("no_effect", "En ese vídeo casi no hay puntos que se puedan seguir: está muy oscuro, muy movido o es todo liso.", { path: "video", hint: "Prueba con un trozo más tranquilo (`from`, `to`), o con un vídeo con más detalle y menos estela." })
    const s: Solved | null = solveCamera(tracks, count, W, H, p.lens === undefined ? {} : { focal: p.lens / SENSOR })
    if (!s || s.rms > 3) throw new KultureError("no_effect", "No consigo deducir por dónde va la cámara.", { path: "video", hint: "Ayuda saber la focal (`lens`), tapar lo que se mueve solo (`ignore`) o un trozo sin cortes ni golpes (`from`, `to`)." })

    // De pie: hacia arriba, como estaba la cámara de media; y si hay un suelo, lo que diga él
    const { poses } = s, eye = seat(poses[0]), mean = v3.norm(poses.reduce((a, q) => v3.sub(a, [q.R[3], q.R[4], q.R[5]]), [0, 0, 0] as Vec3)), all = s.points.map((q) => q.X as Vec3)
    const at = (q: readonly [number, number]): Vec3 => cast(poses[0], ((q[0] * W - 0.5 - (W - 1) / 2) / s.f), ((q[1] * H - 0.5 - (H - 1) / 2) / s.f))
    let ground: Ground | null = null
    if (!s.still) {
      if (p.floor) {
        // De cada punto que se señala, los que se han seguido por ahí cerca
        const near = (p.floor as unknown[]).map((q, i) => { const d = at(spot(q, `floor[${i}]`)); return s.points.filter(({ X }) => dot(v3.norm(v3.sub(X as Vec3, eye)), d) > Math.cos(0.07)).sort((a, b) => dot(v3.norm(v3.sub(b.X as Vec3, eye)), d) - dot(v3.norm(v3.sub(a.X as Vec3, eye)), d)).slice(0, 3).map((x) => x.X as Vec3) })
        ground = planeOf(near.flat(), mean)
        if (!ground) throw new KultureError("no_effect", "Junto a esos puntos del suelo no se ha podido seguir nada.", { path: "floor", hint: "Señala sitios con dibujo: una mancha, una junta, la esquina de una baldosa." })
      } else ground = groundIn(all, mean, v3.norm(poses.reduce((a, q) => v3.add(a, [q.R[0], q.R[1], q.R[2]]), [0, 0, 0] as Vec3)), eye)
    }
    let n = mean, d = 0
    if (ground) ({ n, d } = ground)
    else if (s.still) d = dot(n, eye) - 1
    else {
      // Lo que se ve al pie de la cámara es lo que pisa quien rueda; el fondo de un valle, no
      const foot = s.points.filter(({ X }) => { const p = poses[0], z = p.R[6] * X[0] + p.R[7] * X[1] + p.R[8] * X[2] + p.t[2], v = (p.R[3] * X[0] + p.R[4] * X[1] + p.R[5] * X[2] + p.t[1]) / z; return z > 0 && v * s.f > 0.2 * H && dot(n, X as Vec3) < dot(n, eye) }).map((q) => q.X as Vec3), low = (foot.length > 5 ? foot : all).map((q) => dot(n, q)).sort((a, b) => a - b)
      d = low[Math.floor((foot.length > 5 ? 0.4 : 0.04) * low.length)]
      tx.warnings.push("No veo un suelo llano en el vídeo: lo he puesto a la altura de lo que se ve al pie de la cámara. Con `floor`, tres puntos que estén en él, sale mejor.")
    }
    const high = Math.max(1e-9, dot(n, eye) - d), hit = (q: readonly [number, number], path: string): Vec3 => { const r = at(q), k = dot(n, r); if (k > -1e-3) throw new KultureError("bad_params", "Ese punto no está en el suelo: queda en el horizonte o más arriba.", { path, received: q }); return v3.add(eye, v3.scale(r, -high / k)) }
    const scale = p.measure ? p.measure.metres / Math.max(1e-9, v3.dist(hit(spot(p.measure.from, "measure.from"), "measure.from"), hit(spot(p.measure.to, "measure.to"), "measure.to"))) : (p.height ?? 1.6) / high
    // Mirando hacia +Y al empezar, con el origen en el suelo, donde mira
    const ahead = cast(poses[0], 0, 0), flat = v3.sub(ahead, v3.scale(n, dot(n, ahead))), y: Vec3 = v3.len(flat) > 0.05 ? v3.norm(flat) : v3.norm(v3.cross(n, [poses[0].R[0], poses[0].R[1], poses[0].R[2]])), x = v3.cross(y, n), down = -dot(n, ahead)
    const foot = v3.sub(eye, v3.scale(n, high)), reach = down > 0.05 ? Math.min((high * v3.len(flat)) / down, 12 * high) : s.still ? 4 * high : Math.max(2 * high, 0.5 * median(all.map((q) => dot(v3.sub(q, eye), y)))), origin = v3.add(foot, v3.scale(y, reach))
    const world = (q: Vec3): Vec3 => { const e = v3.sub(q, origin); return [dot(e, x) * scale, dot(e, y) * scale, dot(e, n) * scale] }, turn = (q: ArrayLike<number>): Vec3 => [dot(q, x), dot(q, y), dot(q, n)]
    const lens = (s.f / long) * SENSOR, footage: Footage = { frames: reel.frames, first: reel.first + first, count, fps, ...(p.start ? { start: p.start } : {}), ...(reel.file ? { file: reel.file } : {}) }
    const keys = poses.map((q, k) => {
      const right = turn([q.R[0], q.R[1], q.R[2]]), under = turn([q.R[3], q.R[4], q.R[5]]), front = turn([q.R[6], q.R[7], q.R[8]]), m = [...right, 0, -under[0], -under[1], -under[2], 0, -front[0], -front[1], -front[2], 0, 0, 0, 0, 1] as unknown as Mat4
      return { time: p.start + k / fps, position: world(seat(q)), rotation: m4.toEuler(m) }
    })
    const aim = v3.add(keys[0].position, v3.scale(turn(ahead), Math.max(0.5, v3.dist(world(origin), keys[0].position))))
    const cam = tx.add({ name: p.name, camera: { ...DEFAULT_CAMERA, lens, aim, ...(Math.abs(s.k) > 0.004 ? { bend: [s.k, 0] as const } : {}), photo: { image: name(0), pixels, subject: null, target: null, video: footage } }, t: keys[0].position, r: keys[0].rotation })
    tx.setScene({ camera: cam.id, aspect: pixels[0] / pixels[1] })
    runOp(tx, tx.state, { op: "anim.keys", target: cam.id, clip: "toma", keys: keys.map((k) => ({ ...k, ease: "linear" })) }, "camera.track")
    // Unos cuantos sitios que se reconozcan, repartidos por el primer fotograma
    const told: { at: Vec3; image: number[] }[] = [], cell = new Set<string>()
    if (!s.still) for (const { X, track } of s.points) { const t = tracks[track]; if (t.first > 0) continue; const u = (t.x[0] + 0.5) / W, v = (t.y[0] + 0.5) / H, key = `${Math.floor(u * 6)}|${Math.floor(v * 4)}`; if (cell.has(key)) continue; cell.add(key); told.push({ at: rv(world(X as Vec3)), image: [r3(u), r3(v)] }) }
    const path = keys.reduce((a, k, i) => a + (i ? v3.dist(k.position, keys[i - 1].position) : 0), 0)
    if (s.rms > 1) tx.warnings.push(`Los puntos cuadran con ${r3(s.rms)} píxeles de error: es bastante, y lo que se ponga puede bailar. Suele ser por algo que se mueve solo (\`ignore\`) o por mucha estela.`)
    if (s.still) tx.warnings.push("La cámara no cambia de sitio, solo gira: no se puede saber a qué distancia está cada cosa. El suelo va a la altura que da `height`.")
    tx.focus(world(origin))
    return { id: cam.id, frames: count, seconds: r3(count / fps), start: p.start, tracked: s.points.length, error: `${r3(s.rms * (pixels[0] / W))} px`, lens: r3(lens), ...(Math.abs(s.k) > 0.004 ? { bend: [r3(s.k), 0] } : {}), moves: s.still ? "gira sin moverse del sitio" : `${r3(path)} m`, height: r3(high * scale), floor: ground ? `${ground.many} puntos` : "sin suelo a la vista", points: told.slice(0, 20), next: "Pon algo en el suelo (z = 0) delante de la cámara, scene.set { floor: 'shadow' }, mira con render { time: 1, background: 'photo' } y rueda con render { video: true, background: 'photo' }." }
  },
})
const median = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1] ?? 1
