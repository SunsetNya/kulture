// La cámara de un vídeo, sacada del vídeo: camera.track (src/track/) y lo que se rueda encima de él.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eyeOf } from "../src/core/eye.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { readImage } from "../src/io/image.ts"
import { follow, lookOf } from "../src/track/points.ts"
import { type Solved, solveCamera, turn } from "../src/track/solve.ts"

const W = 960, H = 540, N = 40
/** Puntos inventados vistos por una cámara conocida: con el ruido de un buen seguimiento, y uno de cada diez de algo que se mueve solo. */
function filmed(kind: "lado" | "suelo" | "gira", mm: number, k1 = 0): { tracks: { first: number; x: number[]; y: number[] }[]; cams: { R: Float64Array; c: number[] }[] } {
  let seed = 7
  const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }, gauss = (): number => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(6.2831853 * rnd()), f = (mm / 36) * W
  const P = Array.from({ length: 260 }, (_, i) => (kind === "suelo" || i % 2 ? [rnd() * 12 - 6, 1.5, 2 + rnd() * 14] : [rnd() * 12 - 6, 1.5 - rnd() * 4, 5 + rnd() * 10]))
  const cams = Array.from({ length: N }, (_, k) => { const u = k / (N - 1); return { c: kind === "gira" ? [0, 0, 0] : [2.4 * u - 1.2, 0.15 * Math.sin(5 * u), 0.8 * u], R: turn(0.1 + 0.03 * Math.sin(7 * u), kind === "gira" ? 0.7 * u - 0.35 : -0.28 * (u - 0.5), 0.02 * Math.sin(9 * u)) } })
  const tracks = P.flatMap((X, i) => {
    const t = { first: -1, x: [] as number[], y: [] as number[] }
    for (const [k, { R, c }] of cams.entries()) {
      const d = X.map((v, e) => v - c[e]!), y = [0, 1, 2].map((r) => R[r * 3]! * d[0]! + R[r * 3 + 1]! * d[1]! + R[r * 3 + 2]! * d[2]!), a = y[0]! / y[2]!, b = y[1]! / y[2]!, m = 1 + k1 * (a * a + b * b), x = f * a * m + (W - 1) / 2, v = f * b * m + (H - 1) / 2
      if (y[2]! > 0.5 && x > 8 && v > 8 && x < W - 8 && v < H - 8) { if (t.first < 0) t.first = k; t.x.push(x + 0.15 * gauss() + (i % 10 ? 0 : 1.3 * t.x.length)); t.y.push(v + 0.15 * gauss()) } else if (t.first >= 0) break
    }
    return t.x.length > 3 ? [t] : []
  })
  return { tracks, cams }
}
/** Lo que se aparta el camino (en partes de lo que anda) y el giro (en grados), puesto uno encima del otro. */
function off(s: Solved, cams: { R: Float64Array; c: number[] }[]): { way: number; deg: number } {
  const dot = (a: number[], b: number[]): number => a.reduce((q, v, i) => q + v * b[i]!, 0), into = (R: ArrayLike<number>, p: number[], o: number[]): number[] => [0, 1, 2].map((r) => dot([R[r * 3]!, R[r * 3 + 1]!, R[r * 3 + 2]!], p.map((v, i) => v - o[i]!)))
  const A = s.poses.map(({ R, t }) => [0, 1, 2].map((i) => -(R[i]! * t[0]! + R[3 + i]! * t[1]! + R[6 + i]! * t[2]!))), a = A.map((p) => into(s.poses[0]!.R, p, A[0]!)), b = cams.map((c) => into(cams[0]!.R, c.c, cams[0]!.c)), k = a.reduce((q, v, i) => q + dot(v, b[i]!), 0) / Math.max(1e-12, a.reduce((q, v) => q + dot(v, v), 0)), long = b.slice(1).reduce((q, v, i) => q + Math.hypot(...v.map((x, j) => x - b[i]![j]!)), 0)
  const rel = (R: ArrayLike<number>, S: ArrayLike<number>): number[] => Array.from({ length: 9 }, (_, i) => { const r = Math.floor(i / 3), c = i % 3; return R[r * 3]! * S[c * 3]! + R[r * 3 + 1]! * S[c * 3 + 1]! + R[r * 3 + 2]! * S[c * 3 + 2]! })
  return { way: long ? Math.max(...a.map((v, i) => Math.hypot(...v.map((x, j) => k * x - b[i]![j]!)))) / long : 0, deg: Math.max(...cams.map((c, i) => Math.acos(Math.min(1, (dot(rel(s.poses[i]!.R, s.poses[0]!.R), rel(c.R, cams[0]!.R)) - 1) / 2)) * 57.3)) }
}

test("un trozo de imagen se encuentra en la siguiente con centésimas de píxel, aunque cambie la luz", () => {
  // Manchas sueltas: con un dibujo que se repite, dar con el de al lado no sería un fallo
  const spots = Array.from({ length: 260 }, (_, i) => [(i * 73.13) % 240 - 20, (i * 41.71) % 190 - 20, 2.5 + (i % 5), (i % 2 ? 1 : -1) * (20 + (i % 7) * 6)])
  const picture = (dx: number, dy: number, gain = 1, lift = 0): Float32Array => Float32Array.from({ length: 200 * 150 }, (_, i) => { const x = (i % 200) - dx, y = Math.floor(i / 200) - dy; let v = 90; for (const [a, b, s, k] of spots) v += k! * Math.exp(-((x - a!) ** 2 + (y - b!) ** 2) / (2 * s! * s!)); return lift + gain * v })
  const a = lookOf(picture(0, 0), 200, 150)
  for (const [dx, dy, gain, lift] of [[3.37, -2.18, 1, 0], [8.6, -6.25, 1, 0], [1.5, 0.5, 1.05, 12]] as const) { const p = follow(a, lookOf(picture(dx, dy, gain, lift), 200, 150), 60, 50); assert.ok(p && Math.hypot(p[0] - 60 - dx, p[1] - 50 - dy) < 0.02, `${dx}, ${dy}: ${p}`) }
})

test("de unos puntos seguidos salen la focal y el camino, sin decir nada; también mirando solo al suelo, y con una lente que curva", () => {
  for (const [kind, mm, k1, way, deg] of [["lado", 28, 0, 0.012, 0.6], ["suelo", 35, 0, 0.03, 1.2], ["lado", 18, -0.12, 0.012, 0.6]] as const) {
    const { tracks, cams } = filmed(kind, mm, k1), s = solveCamera(tracks, N, W, H)!, e = off(s, cams)
    assert.ok(Math.abs(((s.f / W) * 36) / mm - 1) < (kind === "suelo" ? 0.06 : 0.03), `${kind}: ${(s.f / W) * 36} mm, y eran ${mm}`)
    assert.ok(e.way < way && e.deg < deg && !s.still, `${kind}: el camino se aparta ${e.way} y el giro ${e.deg}°`)
    if (k1) assert.ok(Math.abs(s.k - k1) < 0.02, `dobla ${s.k}, y eran ${k1}`)
  }
})

test("una cámara en un trípode se reconoce: gira sin moverse, y se saca su focal", () => {
  const { tracks, cams } = filmed("gira", 35), s = solveCamera(tracks, N, W, H)!
  assert.ok(s.still && Math.abs(((s.f / W) * 36) / 35 - 1) < 0.03 && off(s, cams).deg < 0.3, `${s.still} ${(s.f / W) * 36} ${off(s, cams).deg}`)
})

test("camera.track: del vídeo a la escena, con el suelo en su sitio y en metros, y lo de la escena rodado encima", async () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-seguir-"))), go = (...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
  const M = 36, u = (i: number): number => i / M
  go({ op: "material.create", name: "cuadros", preset: "tiles", scale: 1 }, { op: "material.create", name: "muro", preset: "brick" }, { op: "material.create", name: "madera", preset: "wood" }, { op: "mesh.plane", name: "suelo", size: [14, 14], material: "madera" }, { op: "mesh.box", name: "pared", size: [14, 0.3, 4], at: [0, 5, 2], material: "muro" }, ...[[-2, 2, 0.5], [1.8, 1, 0.4], [0.3, 3.4, 0.7], [-0.8, 0.2, 0.25]].map(([x, y, h], i) => ({ op: "mesh.box", name: `c${i}`, size: [2 * h!, 1.6 * h!, 2 * h!], at: [x, y, h], rotate: [0, 0, 20 * i], material: "muro" })),
    { op: "camera.create", name: "real", at: [-1.4, -5, 1.7], lookAt: [0, 2, 0.6], lens: 28 }, { op: "scene.set", aspect: "16:9" },
    { op: "anim.keys", target: "real", clip: "toma", keys: Array.from({ length: M + 1 }, (_, i) => { const at = [-1.4 + 2.4 * u(i), -5 + u(i), 1.7 + 0.1 * Math.sin(5 * u(i))], d = [0.3 * u(i) - at[0]!, 2 - at[1]!, 0.6 - at[2]!]; return { time: i / 24, position: at, rotation: [90 + Math.atan2(d[2]!, Math.hypot(d[0]!, d[1]!)) * 57.29578, 0, Math.atan2(-d[0]!, d[1]!) * 57.29578], ease: "linear" } }) })
  const shot = await k.render({ camera: "real", video: { from: 0, to: 1.5, fps: 24 }, quality: "sketch", width: 800, wait: true, file: "toma/" } as any) as any
  assert.equal(shot.status, "done", JSON.stringify(shot.error ?? shot.info))
  const eyes = (id: string): any[] => Array.from({ length: M + 1 }, (_, i) => { const s = stateAtTime(k.doc.state, i / 24); return eyeOf(s, s.objects.get(id)!, 16 / 9) }), truth = eyes("real")
  await k.io({ action: "new", name: "encima", force: true })
  const r = go({ op: "camera.track", video: "toma", height: 1.7, name: "seguida" }).results[0], mine = eyes("seguida"), long = (l: any[]): number => l.slice(1).reduce((q, e, i) => q + Math.hypot(...e.eye.map((v: number, j: number) => v - l[i].eye[j])), 0)
  assert.ok(Math.abs(r.lens / 28 - 1) < 0.08, `${r.lens} mm`)
  assert.ok(Math.abs(long(mine) / long(truth) - 1) < 0.12, `anda ${long(mine)} m, y eran ${long(truth)}`)
  mine.forEach((e, i) => { assert.ok(Math.abs(e.eye[2] - truth[i].eye[2]) < 0.05, `en el ${i}, a ${e.eye[2]} m del suelo, y eran ${truth[i].eye[2]}`); assert.ok(Math.abs(Math.asin(e.forward[2]) - Math.asin(truth[i].forward[2])) < 0.02, `en el ${i}, mira ${e.forward}`) })
  assert.ok(r.points.length > 6 && k.doc.state.scene.camera === "seguida")
  // Encima del vídeo: donde no hay nada, el vídeo tal cual; donde hay algo, eso
  go({ op: "material.create", name: "luz", color: "#000000", emissive: "#00ff00", emissiveStrength: 1, specular: 0 }, { op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], material: "luz" }, { op: "scene.set", floor: "none" })
  const o = { background: "photo", width: 400, samples: 2, device: "cpu", denoise: false, exposure: 0, tone: "neutral", wait: true }, film = await k.render({ ...o, video: { from: 0.5, to: 0.6, fps: 24 }, file: "junto/" } as any) as any
  assert.equal(film.status, "done", JSON.stringify(film.error ?? film.info))
  const a = readImage(readFileSync(join(k.root, "proyectos", "junto", "00001.png")), "a") as any, b = readImage(readFileSync(join(k.root, "proyectos", "toma", "00013.png")), "b") as any, at = (i: any, x: number, y: number): number[] => { const c = i.data.length / i.width / i.height, q = (Math.round(y * i.height) * i.width + Math.round(x * i.width)) * c; return [0, 1, 2].map((e) => i.data[q + e]) }
  for (const [x, y] of [[0.1, 0.2], [0.9, 0.3], [0.15, 0.85]]) { const p = at(a, x!, y!), q = at(b, x!, y!); assert.ok(p.every((v, i) => Math.abs(v - q[i]!) < 40), `en ${x}, ${y}: ${p}, y en el vídeo ${q}`) }
  let green = 0
  for (let y = 0; y < a.height; y += 2) for (let x = 0; x < a.width; x += 2) { const p = at(a, x / a.width, y / a.height); if (p[1]! > 200 && p[0]! < 120) green++ }
  assert.ok(green > 40, `la bola ocupa ${green}`)
  const bad = k.do({ ops: [{ op: "camera.track", video: "toma", to: 0.1 }] } as any) as any
  assert.equal(bad.error.path, "to")
  await k.close()
})
