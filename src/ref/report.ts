// La comparación con una foto, contada para quien tiene que corregir: una nota, qué mover (con la operación ya escrita), qué
// sobra y qué falta, y los anchos que no cuadran. Lo que no cambia nada no se dice.

import { type Vec3, r3 } from "../math/vec.ts"
import { type Obj, type State } from "../core/doc.ts"
import { type Eye, eyeOf, portrayed } from "../core/eye.ts"
import { KultureError } from "../core/errors.ts"
import { Tx, runOp } from "../core/ops.ts"
import { callThem, idRanges } from "../core/families.ts"
import type { Fix, Sample, Shape, View, Zone } from "./compare.ts"
import { hexOf, toLab } from "./picture.ts"
import { type Reference, referenceOf } from "./reference.ts"
import { type Toner, untone } from "../render/tone.ts"
import { lazily } from "../core/lazy.ts"

const compare = lazily(import.meta.url)<typeof import("./compare.ts")>("./compare.ts")

/** Una imagen de tu modelo ya hecha, en luz lineal y al tamaño de la foto de trabajo; la curva con la que se reveló y sus pasos de exposición. */
export type Shot = { rgb: Float32Array; tone: Toner; ev: number }
export type Comparison = { camera: Obj; eye: Eye; reference: Reference; view: View; zones: Zone[]; fixes: Fix[]; score: number; info: Record<string, unknown> }

const pc = (v: number): string => `${v > 0 ? "+" : ""}${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)} %`
/** Una medida, en la unidad en la que se lee mejor. */
export const long = (m: number): string => {
  const a = Math.abs(m)
  return a >= 1 ? `${Number(m.toPrecision(3))} m` : a >= 0.01 ? `${Number((m * 100).toPrecision(2 + (a >= 0.1 ? 1 : 0)))} cm` : `${Number((m * 1000).toPrecision(2))} mm`
}
/** Con cuatro cifras. */
const four = (v: number): number => Number(v.toPrecision(4))
/** Metros, sin decimales que la foto no puede dar. */
export const place = (p: Vec3, metres: number): Vec3 => {
  const n = Math.max(0, Math.ceil(-Math.log10(metres / 4)))
  return p.map((v) => Number(v.toFixed(n)) || 0) as Vec3
}

/** En qué parte del sujeto de la foto cae algo. */
function whereIn(s: Sample, [u, v]: [number, number]): string {
  const { w, h } = s.picture, [x0, y0, x1, y1] = s.box, x = (u * w - x0) / Math.max(1, x1 - x0), y = (v * h - y0) / Math.max(1, y1 - y0), across = x < 0.34 ? "a la izquierda" : x > 0.66 ? "a la derecha" : "", tall = y < 0.34 ? "arriba" : y > 0.66 ? "abajo" : ""
  return `${tall} ${across}`.trim() || "en el centro"
}

/** Un arreglo, en palabras: lo que hay que hacer, mirando la imagen. */
export function sayFix(f: Fix, metres: number): string {
  const least = metres * 0.8, go: string[] = [], who = f.whole ? "todo el modelo" : f.target.length > 1 ? callThem(f.target) : `«${f.target[0]}»`
  if (Math.abs(f.right) > least) go.push(`${long(Math.abs(f.right))} a la ${f.right > 0 ? "derecha" : "izquierda"}`)
  if (Math.abs(f.up) > least) go.push(`${long(Math.abs(f.up))} hacia ${f.up > 0 ? "arriba" : "abajo"}`)
  const w = f.wide - 1, t = f.tall - 1, size: string[] = []
  if (Math.abs(w - t) < 0.025 && Math.abs(w) > 0.02) size.push(`un ${Math.round(Math.abs((w + t) / 2) * 100)} % ${w > 0 ? "más grande" : "más pequeño"}`)
  else {
    if (Math.abs(w) > 0.02) size.push(`un ${Math.round(Math.abs(w) * 100)} % más ${w > 0 ? "ancho" : "estrecho"}`)
    if (Math.abs(t) > 0.02) size.push(`un ${Math.round(Math.abs(t) * 100)} % más ${t > 0 ? "alto" : "bajo"}`)
  }
  return [`${who}`, [go.length ? `mover ${go.join(" y ")}` : "", size.length ? `hacer ${size.join(" y ")}` : ""].filter(Boolean).join("; ")].join(": ")
}

/** Los anchos por alturas que no cuadran: [alto desde la base, en la foto, en el tuyo], en metros. */
function widthsOf(s: Sample, shape: Shape, most = 8): [number, number, number][] {
  const { w } = s.picture, [x0, y0, x1, y1] = s.box, out: [number, number, number][] = [], rows = 16, tall = y1 - y0
  const wide = (m: Uint8Array, y: number): number => {
    let a = w, b = -1
    for (let x = 0; x < w; x++) if (m[y * w + x]) (a = Math.min(a, x)), (b = x)
    return b < a ? 0 : b - a + 1
  }
  for (let i = 0; i < rows; i++) {
    const y = Math.min(y1 - 1, Math.floor(y0 + ((i + 0.5) / rows) * tall)), a = wide(s.mask, y), b = wide(shape.mine, y)
    if (Math.abs(a - b) > Math.max(2.5, (x1 - x0) * 0.02)) out.push([four((y1 - y - 0.5) * shape.metres), four(a * shape.metres), four(b * shape.metres)])
  }
  while (out.length > most) {
    // Sobran filas: se van las que menos se apartan
    const least = out.reduce((m, r, i) => (Math.abs(r[1] - r[2]) < Math.abs(out[m][1] - out[m][2]) ? i : m), 0)
    out.splice(least, 1)
  }
  return out
}

const median = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1] ?? 0

/** De qué color es en la foto lo que en el tuyo lleva cada material y, si hay una imagen hecha, qué color ponerle y qué le pasa a la luz. */
function colorsOf(state: State, s: Sample, view: View, shot: Shot | null): Record<string, unknown> {
  const { who, tri, W, H } = view.sight.seen, items = view.stage.items, sets = new Map<string, { object: string; ref: number[][]; mine: number[][]; n: number }>()
  // Solo píxeles bien dentro: ni bordes ni sitios donde aún no coinciden las dos imágenes
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const i = y * W + x, k = who[i]
    if (!k || !s.mask[i] || who[i - 2] !== k || who[i + 2] !== k || who[i - 2 * W] !== k || who[i + 2 * W] !== k) continue
    const it = items[k - 1], slot = it.tri.triMaterial[tri[i] >= 2 ** 31 ? tri[i] - 2 ** 31 : tri[i]] ?? 0, id = it.obj.materials[slot] ?? "", key = id || `·${it.obj.id}`
    let q = sets.get(key)
    if (!q) sets.set(key, (q = { object: it.obj.id, ref: [[], [], []], mine: [[], [], []], n: 0 }))
    if (q.n++ % 3) continue
    for (let c = 0; c < 3; c++) {
      q.ref[c].push(s.picture.rgb[i * 3 + c])
      if (shot) q.mine[c].push(shot.rgb[i * 3 + c])
    }
  }
  const hex = (h: string): number[] => [1, 3, 5].map((i) => ((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))(parseInt(h.slice(i, i + 2), 16) / 255)), lum = (c: number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  const rows = [...sets].filter(([, q]) => q.n > Math.max(40, s.area * 0.004)).map(([key, q]) => {
    const material = key.startsWith("·") ? null : state.materials.get(key) ?? null, ref = q.ref.map(median), base = hex(material?.color ?? "#b8b8b8"), mine = shot ? q.mine.map(median) : base
    return { material, object: q.object, n: q.n, ref, mine, base }
  })
  if (!rows.length) return {}
  const total = rows.reduce((a, r) => a + r.n, 0), weighted = (f: (r: (typeof rows)[number]) => number): number => {
    const l = rows.map((r) => [f(r), r.n] as const).sort((a, b) => a[0] - b[0])
    let seen = 0
    for (const [v, n] of l) if ((seen += n) >= total / 2) return v
    return 0
  }
  const safe = (v: number): number => Math.max(2e-4, v), lab = (c: ArrayLike<number>): number[] => {
    const o = [0, 0, 0]
    toLab(Math.max(0, c[0]), Math.max(0, c[1]), Math.max(0, c[2]), o)
    return o
  }
  // La curva del revelado no es recta: se deshace, y se compara la luz que había antes de ella. De lo casi negro no se saca nada
  const floor = (v: number): number => Math.max(0.004, v)
  const lit = new Map(rows.map((r) => [r, shot ? { ref: untone(shot.tone, r.ref.map(floor)), mine: untone(shot.tone, r.mine.map(floor)) } : { ref: r.ref, mine: r.mine }])), steps = (r: (typeof rows)[number]): number => Math.log2(safe(lum(lit.get(r)!.ref)) / safe(lum(lit.get(r)!.mine)))
  const plain = (r: (typeof rows)[number]): boolean => !!r.material && !r.material.layers?.length && (r.material.metallic ?? 0) < 0.6, wanted = (r: (typeof rows)[number]): number[] => r.base.map((v, c) => (v * safe(lit.get(r)!.ref[c])) / safe(lit.get(r)!.mine[c]))
  // Lo que les pasa a todos es la luz. Con uno o dos materiales no se sabe si es la luz o el color: se le achaca al color
  // mientras quepa en uno de verdad (nada devuelve más del 90 % de lo que le llega)
  const several = rows.length > 2, spare = Math.max(0, ...rows.filter(plain).map((r) => Math.log2(Math.max(...wanted(r)) / 0.8))), gain = !shot ? 0 : several || !rows.some(plain) ? weighted(steps) : spare, out3 = new Float64Array(3)
  const lines = rows.map((r) => {
    const m = r.material, own = lit.get(r)!.mine.map((v) => v * 2 ** gain)
    if (shot) shot.tone(own[0], own[1], own[2], out3)
    // La diferencia, una vez quitado lo que es solo más o menos luz en toda la imagen. Sin un render no se sabe cuánta luz le
    // da a cada cosa: entonces solo cuenta el tono
    const a = lab(r.ref), b = lab(shot ? out3 : r.mine), tone = (c: number[], k: number): number => (60 * c[k]) / Math.max(12, c[0]), differs = shot ? Math.hypot(a[0] - b[0], 1.6 * (a[1] - b[1]), 1.6 * (a[2] - b[2])) : Math.hypot(tone(a, 1) - tone(b, 1), tone(a, 2) - tone(b, 2))
    const next = shot && plain(r) ? hexOf(...(wanted(r).map((v) => Math.min(0.9, Math.max(0.002, v / 2 ** gain))) as [number, number, number])) : null
    return { n: r.n, differs, line: { ...(m ? { material: m.id } : { object: r.object }), photo: hexOf(...(r.ref as [number, number, number])), yours: shot ? hexOf(...(r.mine as [number, number, number])) : m?.color ?? "(sin material)", ...(next ? { do: { op: "material.update", id: m!.id, color: next } } : {}) } }
  }).filter((r) => r.differs > (shot ? 5 : 9)).sort((a, b) => b.differs * Math.sqrt(b.n) - a.differs * Math.sqrt(a.n)).slice(0, 6).map((r) => r.line)
  const out: Record<string, unknown> = { ...(lines.length ? { colors: lines } : {}) }
  if (!shot) return out

  // La luz: cuánta, de qué tono y de qué lado
  const warm = several ? weighted((r) => Math.log2(safe(lit.get(r)!.ref[0]) / safe(lit.get(r)!.ref[2]) / (safe(lit.get(r)!.mine[0]) / safe(lit.get(r)!.mine[2])))) : 0, light: Record<string, unknown> = {}
  if (Math.abs(gain) > 0.2) {
    light.exposure = `${gain > 0 ? "+" : ""}${gain.toFixed(1)} EV: la foto es más ${gain > 0 ? "clara" : "oscura"}`
    light.do = { op: "scene.set", exposure: Math.round((shot.ev + gain) * 10) / 10 }
  }
  if (Math.abs(warm) > 0.3) light.tint = `la foto es más ${warm > 0 ? "cálida" : "fría"}`
  // Hacia dónde se aclara cada pieza, en la foto y en el tuyo
  const slant = [0, 0], sum = [0]
  items.forEach((_, k) => {
    const n = [0, 0, 0, 0, 0, 0, 0, 0, 0]
    for (let i = 0; i < who.length; i += 2) if (who[i] === k + 1 && s.mask[i]) {
      const x = i % W, y = Math.floor(i / W), d = Math.log2(safe(lum([s.picture.rgb[i * 3], s.picture.rgb[i * 3 + 1], s.picture.rgb[i * 3 + 2]])) / safe(lum([shot.rgb[i * 3], shot.rgb[i * 3 + 1], shot.rgb[i * 3 + 2]])))
      if (Math.abs(d) > 4) continue
      n[0]++
      n[1] += x
      n[2] += y
      n[3] += d
      n[4] += x * x
      n[5] += y * y
      n[6] += x * d
      n[7] += y * d
    }
    if (n[0] < 200) return
    const vx = n[4] / n[0] - (n[1] / n[0]) ** 2, vy = n[5] / n[0] - (n[2] / n[0]) ** 2
    // En pasos de luz de un lado a otro de la pieza
    if (vx > 4) slant[0] += n[0] * ((n[6] / n[0] - (n[1] * n[3]) / n[0] ** 2) / vx) * Math.sqrt(12 * vx)
    if (vy > 4) slant[1] += n[0] * ((n[7] / n[0] - (n[2] * n[3]) / n[0] ** 2) / vy) * Math.sqrt(12 * vy)
    sum[0] += n[0]
  })
  if (sum[0]) {
    const [x, y] = slant.map((v) => v / sum[0]), from = [Math.abs(x) > 0.5 ? (x > 0 ? "la derecha" : "la izquierda") : "", Math.abs(y) > 0.5 ? (y > 0 ? "abajo" : "arriba") : ""].filter(Boolean)
    if (from.length) light.side = `en la foto la luz viene más de ${from.join(" y de ")}`
  }
  if (Object.keys(light).length) out.light = light
  return out
}

/** Mueve o estira una copia de la escena con la misma operación que se propone. */
const apply = (state: State, target: string[], change: { move?: Vec3 | undefined; scale?: Vec3 | undefined }): State => {
  const tx = new Tx(state, "comparar")
  runOp(tx, state, { op: "object.transform", target, ...(change.move ? { move: change.move } : {}), ...(change.scale ? { scale: change.scale } : {}) }, "comparar")
  return tx.state
}

/** Las cámaras que tienen foto. */
export const withPhoto = (state: State): Obj[] => [...state.objects.values()].filter((o) => o.kind === "camera" && o.camera?.photo)
/** La cámara con foto que se pide o, si solo hay una, ésa. */
export function photoCamera(state: State, ref: unknown, path: string): Obj {
  const all = withPhoto(state), example = { op: "camera.match", image: "fotos/silla.jpg", view: "front", height: 0.82 }
  if (ref === undefined || ref === true) {
    if (all.length === 1) return all[0]
    if (!all.length) throw new KultureError("not_found", "Ninguna cámara tiene foto con la que comparar.", { path, hint: "Engancha una con camera.match.", example })
    const active = all.find((o) => o.id === state.scene.camera)
    if (active) return active
    throw new KultureError("bad_params", `Hay varias cámaras con foto: di cuál.`, { path, hint: `Con foto: ${all.map((o) => o.id).join(", ")}.` })
  }
  const o = typeof ref === "string" ? state.objects.get(ref) : undefined
  if (o?.camera?.photo) return o
  throw new KultureError("not_found", o ? `"${o.id}" no tiene foto.` : `No existe la cámara ${JSON.stringify(ref)}.`, { path, hint: all.length ? `Con foto: ${all.map((x) => x.id).join(", ")}.` : "Engancha una foto a una cámara con camera.match.", example })
}

/** Con qué se compara la foto de una cámara: lo que se dijo, si queda algo, o todo lo que se retrata. */
export function targetsOf(state: State, camera: Obj): string[] {
  const own = camera.camera!.photo!.target?.filter((id) => state.objects.has(id))
  return own?.length ? own : portrayed(state).map((o) => o.id)
}

/** Compara la escena con la foto de una cámara. `shot`: tu imagen ya hecha, para comparar también colores y luz. `before`: la nota de la última vez. */
export function compareTo(state: State, camera: Obj, o: { shot?: Shot | null; before?: number | undefined; quick?: boolean } = {}): Comparison {
  const photo = camera.camera!.photo!, reference = referenceOf(photo), s = reference.sample, eye = eyeOf(state, camera, s.picture.w / s.picture.h), ids = targetsOf(state, camera)
  if (!ids.length) throw new KultureError("no_effect", "Todavía no hay nada que comparar con la foto.", { hint: `Mide en ella con ask { what: "reference", id: "${camera.id}" } y empieza por los volúmenes grandes.`, example: { what: "reference", id: camera.id } })
  const view = compare().viewOf(state, s, eye, ids), { shape } = view
  if (!shape.mine.some(Boolean)) throw new KultureError("no_effect", `Por la cámara "${camera.id}" no se ve nada de lo que se compara.`, { hint: `Vuelve a ajustarla con camera.match { id: "${camera.id}" }.`, example: { op: "camera.match", id: camera.id } })
  const { fixes, after } = s.whole || o.quick ? { fixes: [], after: shape } : compare().fixesOf(state, s, eye, ids, view, apply), { zones, more } = s.whole ? { zones: [], more: 0 } : compare().zonesOf(s, view.sight, eye, shape)
  // Las piezas de dentro cuentan por lo que podrían encajar y no encajan: una pieza negra sobre otra negra no tiene borde que ver
  const placed = (q: Shape): number => (after.inside ? Math.min(1, (q.inside ?? after.inside) / after.inside) : 1), grade = (q: Shape): number => 100 * (0.85 * q.overlap + 0.15 * placed(q)), score = Math.round(grade(shape) * 10) / 10
  const [pw, ph] = shape.size.photo, [yw, yh] = shape.size.yours, upright = Math.abs(eye.forward[2]) < 0.87, widths = s.whole || !upright ? [] : widthsOf(s, shape)
  // Si falta algo en la foto y hay piezas tuyas que desde aquí no asoman, puede que sean ésas
  const hidden = zones.some((z) => z.kind === "missing") ? view.stage.items.filter((_, i) => !view.rims[i].x.length).map((it) => it.obj.id) : [], lost = photo.target?.filter((id) => !state.objects.has(id)) ?? []
  const warnings = [
    ...(s.sure < 0.75 && !s.whole ? [`El recorte del sujeto en la foto no es seguro (${s.sure}): míralo en la hoja antes de fiarte de los números, y corrígelo con camera.match { id: "${camera.id}", subject: … }.`] : []),
    ...(lost.length ? [`${callThem(lost)} ya no existe${lost.length > 1 ? "n" : ""}: di con qué se compara ahora con camera.match { id: "${camera.id}", target: […] }.`] : []),
  ]
  const info: Record<string, unknown> = {
    camera: camera.id, image: photo.image, ...(s.whole ? {} : { score, ...(o.before !== undefined ? { before: o.before } : {}), overlap: r3(shape.overlap), missing: r3(shape.missing), extra: r3(shape.extra), gapCm: { mean: Number((shape.gap * 100).toPrecision(2)), worst: Number((shape.worst * 100).toPrecision(2)) } }),
    ...(s.whole ? {} : { size: { photo: [four(pw), four(ph)], yours: [four(yw), four(yh)], differs: [pc(yw / Math.max(1e-9, pw) - 1), pc(yh / Math.max(1e-9, ph) - 1)] } }),
    ...(fixes.length ? { fixes: fixes.map((f) => ({ why: sayFix(f, shape.metres), sure: f.sure, do: { op: "object.transform", target: f.target.length === 1 ? f.target[0] : f.target, ...(f.move ? { move: f.move } : {}), ...(f.scale ? { scale: f.scale } : {}) } })), afterFixes: Math.round(grade(after) * 10) / 10 } : {}),
    ...(zones.length ? { zones: zones.map((z, i) => ({ n: i + 1, what: z.kind === "extra" ? "sobra" : "falta", where: whereIn(s, z.spot), ...(z.object ? { [z.kind === "extra" ? "object" : "near"]: z.object } : {}), thick: long(z.depth), at: place(z.at, shape.metres), from: place(z.from, shape.metres), to: place(z.to, shape.metres) })) } : {}), ...(more ? { moreZones: more } : {}),
    ...(hidden.length ? { unseen: idRanges(hidden).slice(0, 12) } : {}),
    ...(widths.length ? { widths } : {}),
    ...colorsOf(state, s, view, o.shot ?? null),
    ...(warnings.length ? { warnings } : {}),
  }
  return { camera, eye, reference, view, zones, fixes, score, info }
}

