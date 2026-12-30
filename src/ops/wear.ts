// Vestir a alguien: camisetas, pantalones, faldas, vestidos, chaquetas, calcetines y guantes a la medida de su cuerpo. La tela cae y hace sus
// arrugas; después sigue a su esqueleto, y la piel de debajo se aparta un poco para no asomar.

import { sharedOut } from "../rig/midway.ts"
import { DEG, type Mat4, type Vec3, boxCenter, boxGrow, emptyBox, m4, r3, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, isShown, restMesh } from "../core/doc.ts"
import { FABRICS } from "../cloth/fabrics.ts"
import { buildCollider } from "../cloth/collider.ts"
import type { Cut, Figure, Limb, Part } from "../cloth/wear.ts"
import { PolyMesh, triangulateFace } from "../mesh/mesh.ts"
import { vertexNormals } from "../mesh/edit.ts"
import { Probe } from "../query/probe.ts"
import { coveredBy, ownWeights, skinnedBy } from "../rig/bind.ts"
import { type Pose, type RigDef, aim, evalPose, skinMatrices, tall } from "../rig/rig.ts"
import { rolesOf } from "../rig/roles.ts"
import type { Weights } from "../rig/weights.ts"
import { fabricOf, thicken } from "./cloth.ts"
import { rigObject } from "./rig.ts"
import { lazily } from "../core/lazy.ts"

const solver = lazily(import.meta.url)<typeof import("../cloth/solver.ts")>("../cloth/solver.ts")
const wear = lazily(import.meta.url)<typeof import("../cloth/wear.ts")>("../cloth/wear.ts")
const weightsLater = lazily(import.meta.url)<typeof import("../rig/weights.ts")>("../rig/weights.ts")

/** Lo que distingue una prenda: con él se sabe qué quitar y contra qué no se mide la siguiente. */
export const CLOTHES = "clothes"
type Kind = Cut["kind"]
const KINDS: { readonly [k in Kind]: { readonly does: string; readonly name: string; readonly sleeves: number; readonly length: number; readonly fabric: string } } = {
  shirt: { does: "camiseta o jersey", name: "camiseta", sleeves: 0.28, length: 0.55, fabric: "cotton" }, trousers: { does: "pantalón", name: "pantalon", sleeves: 0, length: 0.94, fabric: "denim" }, skirt: { does: "falda", name: "falda", sleeves: 0, length: 0.35, fabric: "cotton" },
  dress: { does: "vestido", name: "vestido", sleeves: 0.2, length: 0.5, fabric: "cotton" }, jacket: { does: "chaqueta, abierta por delante", name: "chaqueta", sleeves: 1, length: 0.55, fabric: "wool" }, socks: { does: "calcetines", name: "calcetines", sleeves: 0, length: 0.35, fabric: "cotton" }, gloves: { does: "guantes", name: "guantes", sleeves: 0, length: 0.15, fabric: "leather" },
}
/** Lo que se separa del cuerpo cada corte, en metros de una persona de 1,70, y cuánta tela de más lleva. */
const FITS: { readonly [name: string]: { readonly off: number; readonly ease: number; readonly flare: number; readonly hang: number } } = {
  tight: { off: 0.006, ease: 0, flare: 0.06, hang: 1 }, regular: { off: 0.014, ease: 0.015, flare: 0.22, hang: 0.3 }, loose: { off: 0.028, ease: 0.035, flare: 0.42, hang: 0.08 },
}
const kinds = Object.entries(KINDS).map(([k, v]) => `${k} (${v.does})`).join(", ")

const PARTS: readonly (readonly [RegExp, string])[] = [[/^(cadera|columna|pecho|clavicula|ingle)/, "torso"], [/^(cuello|cabeza)/, "head"], [/^(brazo|antebrazo)/, "arm"], [/^mano/, "hand"], [/^(muslo|pierna)/, "leg"], [/^(pie|dedos)/, "foot"]]
/** De qué parte del cuerpo es cada hueso: los que no se conocen (dedos, ojos, pelo), de la de aquel del que cuelgan. */
function partsOf(rig: RigDef, roles: ReadonlyMap<string, string>): Part[] {
  const by = new Map(rig.bones.map((b) => [b.name, b]))
  return rig.bones.map((b) => {
    for (let x: typeof b | undefined = b; x; x = x.parent === null ? undefined : by.get(x.parent)) {
      const role = roles.get(x.name), hit = role && PARTS.find(([re]) => re.test(role))
      if (hit) return (["torso", "head"].includes(hit[1]) ? hit[1] : `${hit[1]}${/\.[lr]$/.exec(role!)?.[0] ?? ".l"}`) as Part
    }
    return "torso"
  })
}
type Body = { readonly figure: Figure; /** Abierto, a la medida de 1,70, con sus pesos. */ readonly mesh: PolyMesh; readonly own: Weights; /** Lo mismo con el revés de la ropa: contra lo que cae la tela tiene que ser cerrado. */ readonly solid: PolyMesh; /** Lo que lleva cada hueso del reposo a esa postura. */ readonly mats: Float32Array }
/** Una postura cómoda para vestirse: los brazos separados del cuerpo y, para un pantalón, también las piernas. */
function opened(rig: RigDef, at: ReadonlyMap<string, RigDef["bones"][number]>, legs: boolean): Pose {
  let pose: Pose = {}
  for (const [limb, least] of [["brazo", 50], ...(legs ? [["muslo", 13]] : [])] as [string, number][]) for (const [side, out] of [["l", 1], ["r", -1]] as const) {
    const b = at.get(`${limb}.${side}`)
    if (!b) continue
    const d = v3.norm(v3.sub(b.tail, b.head)), wide = Math.atan2(out * d[0], -d[2]) / DEG
    if (d[2] < 0 && wide < least) pose = aim(rig.bones, pose, b.name, v3.norm([out * Math.sin(least * DEG) * Math.hypot(d[0], d[2]), d[1], -Math.cos(least * DEG) * Math.hypot(d[0], d[2])]))
  }
  return pose
}
/** El cuerpo entero, con lo que ya lleve puesto, en postura de vestirse; y dónde tiene cada cosa. */
function bodyOf(rigObj: Obj & { rig: RigDef }, skins: readonly Obj[], worn: readonly Obj[], legs: boolean, under: string): Body {
  const { rig } = rigObj, roles = rolesOf(rig), at = new Map([...roles].map(([bone, role]) => [role, rig.bones.find((b) => b.name === bone)!])), parts = partsOf(rig, roles), k = tall(rig) / 1.7, P: number[] = [], tris: number[] = [], hard: number[] = [], idx: number[] = [], w: number[] = [], part: Part[] = []
  if (!at.has("cadera") || !at.has("cabeza")) throw new KultureError("unsupported", `En "${rigObj.id}" no se reconoce un cuerpo de persona.`, { path: "on", hint: "Hace falta un esqueleto con cadera, cabeza, brazos y piernas: rig.create { template: 'biped', fit: 'cuerpo' }." })
  const pose = opened(rig, at, legs), posed = evalPose(rig.bones, pose), mats = skinMatrices(rig.bones, pose, posed)
  let bare = 0
  for (const o of [...skins, ...worn]) {
    if (o === worn[0]) bare = part.length
    const m = restMesh(o), base = P.length / 3, own: number[] = [], sk = o.skin!, X = moved(m.transformed(sk.bind as Mat4).P, sk, mats)
    for (const x of X) P.push(x / k)
    for (let i = 0; i < m.nv * 4; i++) idx.push(sk.idx[i]), w.push(sk.w[i])
    // De la ropa, solo la cara de fuera: lo que hay debajo es macizo
    const back: number[] = []
    for (let f = 0; f < m.nf; f++) triangulateFace(m, f, o.tags.includes(CLOTHES) && m.regionOf(f) === "inside" ? back : own)
    const flip = m4.det3(sk.bind as Mat4) < 0, folded = new Set(o.tags.includes(CLOTHES) ? Object.values(o.morphs?.keys ?? {}).find((x) => x.worn === under)?.at.map((v) => v + base) : []), main = (v: number): Part => parts[idx[v * 4 + [0, 1, 2, 3].reduce((a, b) => (w[v * 4 + b] > w[v * 4 + a] ? b : a), 0)]]
    for (let i = 0; i < back.length; i += 3) { const t = back.slice(i, i + 3).map((v) => v + base); if (!folded.size) hard.push(...t) }
    for (let i = 0; i < own.length; i += 3) {
      const t = (flip ? [own[i], own[i + 2], own[i + 1]] : [own[i], own[i + 1], own[i + 2]]).map((v) => v + base), votes = t.map(main)
      // Lo que queda recogido debajo de la cinturilla no hace bulto
      if (t.some((v) => folded.has(v))) continue
      tris.push(...t)
      // Una camiseta metida por dentro no sujeta el pantalón: el que choca es el cuerpo
      if (!folded.size) hard.push(...t)
      part.push(votes[0] === votes[1] || votes[0] === votes[2] ? votes[0] : votes[1])
    }
  }
  if (!worn.length) bare = part.length
  const spot = (role: string, end = false): Vec3 | null => { const b = at.get(role); return b ? v3.scale((end ? posed.tail : posed.head)[posed.index.get(b.name)!], 1 / k) : null }
  const pair = (up: string, low: string, end: string): Figure["arms"] => { const [l, r] = (["l", "r"] as const).map((s): Limb | null => { const a = spot(`${up}.${s}`), b = spot(`${low}.${s}`); return a && b ? [a, b, spot(`${end}.${s}`) ?? spot(`${low}.${s}`, true)!] : null }); return l && r ? { l, r } : null }
  const thighs = pair("muslo", "pierna", "pie"), skull = spot("cabeza")!, z = thighs ? (thighs.l[0][2] + thighs.r[0][2]) / 2 + 0.1 : spot("cadera")![2] + 0.08
  // El centro de la cintura, por lo que hay de cuerpo a esa altura
  const ring: Vec3[] = []
  part.forEach((x, i) => { if (x === "torso") for (let c = 0; c < 3; c++) { const v = tris[i * 3 + c] * 3; if (Math.abs(P[v + 2] - z) < 0.02) ring.push([P[v], P[v + 1], z]) } })
  const box = ring.reduce((b, p) => (boxGrow(b, p), b), emptyBox()), mid = ring.length ? boxCenter(box) : spot("cadera")!, made = (list: number[]): PolyMesh => { const c = list.length / 3; return new PolyMesh(P, Array.from({ length: c + 1 }, (_, i) => i * 3), list, new Array(c).fill(0), new Array(c).fill(0), [""]) }, mesh = made(tris)
  return { figure: { P: Float64Array.from(P), N: vertexNormals(mesh), tris, part, bare, arms: pair("brazo", "antebrazo", "mano"), legs: thighs, neck: spot("cuello") ?? v3.lerp(spot("pecho") ?? spot("cadera")!, skull, 0.9), head: skull, waist: [mid[0], mid[1], z] }, mesh, solid: made(hard), own: { idx: Uint16Array.from(idx), w: Float32Array.from(w) }, mats }
}
/** Lleva unos puntos del reposo a la postura de esas matrices; con `back`, de la postura al reposo. */
function moved(P: ArrayLike<number>, { idx, w }: Weights, mats: Float32Array, back = false): Float64Array {
  const X = new Float64Array(P.length)
  for (let v = 0; v < P.length / 3; v++) {
    const M = new Array<number>(16).fill(0)
    for (let i = v * 4; i < v * 4 + 4; i++) if (w[i] > 0) for (let c = 0; c < 16; c++) M[c] += w[i] * mats[idx[i] * 16 + c]
    X.set(m4.point(back ? m4.invert(M) : M, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]), v * 3)
  }
  return X
}

/** Saca de un cuerpo los puntos que se hayan metido en él, o que hayan quedado a menos de `gap`. Lo que está más hondo que `deep` es de otra parte. */
function clear(body: PolyMesh, X: Float64Array, gap: number, deep: number): void {
  const N = vertexNormals(body), P: number[] = [], M: number[] = []
  for (const v of body.FV) P.push(...body.vert(v)), M.push(N[v * 3], N[v * 3 + 1], N[v * 3 + 2])
  const skin = new Probe(P, Float32Array.from(M))
  for (let v = 0; v < X.length; v += 3) {
    const p: Vec3 = [X[v], X[v + 1], X[v + 2]], hit = skin.nearest(p), d = hit ? v3.dot(v3.sub(p, hit.point), hit.normal) : 1
    if (d < gap && d > -deep) X.set(v3.add(p, v3.scale(hit!.normal, gap - d)), v)
  }
}
/** Los pesos de los de siempre y, detrás, los de cada vértice que ha salido entre dos: la mitad de cada uno. */
function between({ idx, w }: Weights, ends: Int32Array): Weights {
  const n = idx.length / 4, out: Weights = { idx: new Uint16Array(idx.length + ends.length * 2), w: new Float32Array(w.length + ends.length * 2) }
  out.idx.set(idx), out.w.set(w)
  for (let e = 0; e < ends.length / 2; e++) {
    const pull = new Map<number, number>()
    for (const v of [ends[e * 2], ends[e * 2 + 1]]) for (let i = v * 4; i < v * 4 + 4; i++) if (w[i] > 0) pull.set(idx[i], (pull.get(idx[i]) ?? 0) + w[i] / 2)
    const top = [...pull].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, x) => s + x[1], 0)
    top.forEach(([b, x], i) => { out.idx[(n + e) * 4 + i] = b; out.w[(n + e) * 4 + i] = x / sum })
  }
  return out
}
/** Los pesos, repartidos con los de alrededor: una falda no se parte entre las dos piernas. */
function spread(m: PolyMesh, own: Weights, rounds: number, bones: number): Weights {
  const near: number[][] = Array.from({ length: m.nv }, () => [])
  for (const key of m.edges().keys()) { const [a, b] = m.edgeFromKey(key); near[a].push(b); near[b].push(a) }
  let W = new Float32Array(m.nv * bones)
  for (let v = 0; v < m.nv; v++) for (let i = 0; i < 4; i++) W[v * bones + own.idx[v * 4 + i]] += own.w[v * 4 + i]
  for (let r = 0; r < rounds; r++) {
    const X = W.slice()
    near.forEach((list, v) => { if (list.length) for (let b = 0; b < bones; b++) { let s = 0; for (const u of list) s += W[u * bones + b]; X[v * bones + b] = 0.4 * W[v * bones + b] + (0.6 * s) / list.length } })
    W = X
  }
  const out: Weights = { idx: new Uint16Array(m.nv * 4), w: new Float32Array(m.nv * 4) }
  for (let v = 0; v < m.nv; v++) {
    const top = Array.from({ length: bones }, (_, b) => b).filter((b) => W[v * bones + b] > 1e-4).sort((a, b) => W[v * bones + b] - W[v * bones + a]).slice(0, 4), sum = top.reduce((s, b) => s + W[v * bones + b], 0)
    top.forEach((b, i) => { out.idx[v * 4 + i] = b; out.w[v * 4 + i] = W[v * bones + b] / sum })
  }
  return out
}

/** La piel que tapa una prenda, un poco hacia dentro. Cerca de donde acaba, nada: ahí se vería el escalón. */
function tuck(tx: Tx, skins: readonly Obj[], cloth: PolyMesh, under: string, k: number, much: number): void {
  const tris: number[] = [], P: number[] = [], rim: number[] = []
  for (let f = 0; f < cloth.nf; f++) triangulateFace(cloth, f, tris)
  for (const v of tris) P.push(...cloth.vert(v))
  for (const [key, faces] of cloth.edges()) if (faces.length === 1) { const [a, b] = cloth.edgeFromKey(key); rim.push(...cloth.vert(a), ...cloth.vert(b), ...cloth.vert(a)) }
  const flat = new Float32Array(P.length), all = new Probe(P, flat), edge = rim.length ? new Probe(rim, new Float32Array(rim.length)) : null
  for (const { id: skin } of skins) {
    const o = tx.obj(skin), m = o.mesh!, N = vertexNormals(m), B = o.skin!.bind as Mat4, at: number[] = [], d: number[] = [], scale = Math.cbrt(Math.abs(m4.det3(B))) || 1
    for (let v = 0; v < m.nv; v++) {
      const p = v3.scale(m4.point(B, m.vert(v)), 1 / k), hit = all.nearest(p)
      if (!hit || v3.dist(hit.point, p) > 0.06) continue
      const far = edge ? v3.dist(edge.nearest(p)!.point, p) : 1, deep = much * Math.max(0, Math.min(1, (far - 0.012) / 0.03))
      // Solo si la tela está por fuera de ese punto
      if (deep <= 1e-5 || v3.dot(v3.sub(hit.point, p), v3.norm(m4.dir(B, [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]))) < -0.004) continue
      at.push(v)
      for (let c = 0; c < 3; c++) d.push(Math.round(((-N[v * 3 + c] * deep * k) / scale) * 1e6) / 1e6)
    }
    if (at.length) hid(tx, o, under, at, d)
  }
}
const hid = (tx: Tx, o: Obj, under: string, at: number[], d: number[]): void => void tx.update(o.id, { morphs: { mesh: o.morphs?.mesh ?? o.mesh!, keys: { ...o.morphs?.keys, [`~bajo ${under}`]: { at, d, worn: under } }, on: { ...o.morphs?.on, [`~bajo ${under}`]: 1 } } })
/** Una camiseta por dentro del pantalón: lo que baja de la cinturilla se recoge ahí, pegado a la piel, y no asoma por ningún lado. */
function tucked(tx: Tx, o: Obj, skins: readonly Obj[], rig: RigDef, under: string, k: number): void {
  const m = o.mesh!, legs = rig.bones.filter((b) => /^muslo/.test(rolesOf(rig).get(b.name) ?? "")), band = legs.reduce((s, b) => s + b.head[2] / legs.length, 0) + 0.085 * k, room = 0.045 * k, at: number[] = [], d: number[] = [], P: number[] = [], N: number[] = []
  if (!legs.length) return
  for (const s of skins) {
    const b = restMesh(s), n = vertexNormals(b), B = s.skin!.bind as Mat4, tris: number[] = []
    for (let f = 0; f < b.nf; f++) triangulateFace(b, f, tris)
    for (const v of tris) P.push(...m4.point(B, b.vert(v))), N.push(...v3.norm(m4.dir(B, [n[v * 3], n[v * 3 + 1], n[v * 3 + 2]])))
  }
  const skin = new Probe(P, Float32Array.from(N))
  for (let v = 0; v < m.nv; v++) {
    const p = m.vert(v), deep = band - p[2]
    if (deep <= 1e-4) continue
    const up: Vec3 = [p[0], p[1], band - room * (1 - Math.exp(-deep / room))], hit = skin.nearest(up)!, to = v3.lerp(up, v3.add(hit.point, v3.scale(hit.normal, 0.003 * k)), 1 - Math.exp(-deep / (0.3 * room)))
    at.push(v)
    for (let c = 0; c < 3; c++) d.push(Math.round((to[c] - p[c]) * 1e6) / 1e6)
  }
  if (at.length) hid(tx, o, under, at, d)
}

defineOp({
  name: "cloth.wear",
  label: "Vestir",
  summary: `Viste a un personaje con una prenda a la medida de su cuerpo: ${kinds}. La tela cae, hace sus arrugas y luego lo sigue al moverse. Hace falta que tenga esqueleto (rig.create) y la piel vinculada. Una encima de otra: primero la de dentro; cada una se mide con lo que ya lleve puesto.`,
  params: {
    on: S.ref("Quién: su esqueleto o su cuerpo."), garment: S.enum(Object.keys(KINDS), `Qué: ${kinds}.`),
    sleeves: S.num("Mangas: 0, sin ellas; 0.28, cortas; 1, hasta la muñeca.", { optional: true, min: 0, max: 1 }),
    length: S.num("De largo, de 0 a 1 dentro de lo que puede ser esa prenda: un pantalón de 0.3 es corto; una falda de 1, hasta los pies.", { optional: true, min: 0, max: 1 }),
    fit: S.enum(Object.keys(FITS), "Ceñida, normal u holgada.", { default: "regular" }), neck: S.enum(["round", "v", "high"], "Cuello: redondo, de pico o alto.", { default: "round" }),
    fabric: S.str(`Tejido: ${Object.keys(FABRICS).join(", ")}. Lo ligero arruga más.`, { optional: true }), material: S.mat("Material.", { optional: true }),
    thickness: S.num("Grosor de la tela en metros.", { optional: true, min: 0, max: 0.03 }), detail: S.num("Lado de los cuadros con los que se corta, en metros de una persona de 1,70. Menos, más fiel y más lento.", { default: 0.02, min: 0.006, max: 0.06 }),
    tuck: S.bool("Aparta la piel de debajo para que no asome al moverse.", { default: true }), name: S.str("Nombre. Si ya lleva una prenda que se llama así, la cambia.", { optional: true }),
  },
  examples: [{ on: "ana", garment: "shirt", material: "algodon-blanco" }, { on: "ana", garment: "trousers", fit: "tight", material: "vaquero" }, { on: "ana", garment: "skirt", length: 0.5, fit: "loose" }],
  run(tx, p) {
    const kind = p.garment as Kind, def = KINDS[kind], given = tx.obj(p.on), rigObj = rigObject(tx, given.skin ? given.skin.rig : given.id), k = tall(rigObj.rig) / 1.7, name = p.name ?? def.name
    // Repetirla es cambiarla
    const old = [...tx.objects.values()].find((o) => o.tags.includes(CLOTHES) && o.skin?.rig === rigObj.id && o.name === name)
    if (old) {
      tx.remove(old.id)
      for (const o of skinnedBy(tx.state, rigObj.id)) if (o.morphs) { const m = coveredBy(tx.state, o.morphs); if (m !== o.morphs) tx.update(o.id, { morphs: m ?? undefined }) }
    }
    const all = skinnedBy(tx.state, rigObj.id).filter((o) => o.kind === "mesh" && o.mesh?.nf && isShown(tx.state, o)), worn = all.filter((o) => o.tags.includes(CLOTHES)), skins = all.filter((o) => !o.tags.includes(CLOTHES) && (o.skin!.mode !== "rigid" || o.mesh!.nf > 400) && !/^(ojo|iris|parpado|dientes|lengua|ceja)/.test(o.id))
    if (!skins.length) throw new KultureError("no_effect", `"${rigObj.id}" no tiene cuerpo que vestir.`, { path: "on", hint: "Vincula su malla: rig.bind { target: 'cuerpo', rig }." })
    const o = tx.add({ name, mesh: PolyMesh.empty(), parent: rigObj.id, materials: p.material ? [tx.material(p.material).id] : [], smooth: 180, tags: [CLOTHES, kind, "cloth"] })
    const fit = FITS[p.fit], thin = kind === "socks" || kind === "gloves", long = kind === "skirt" || kind === "dress"
    if (kind === "trousers" || kind === "skirt") for (const w of worn) if (w.tags.includes("shirt")) tucked(tx, w, skins, rigObj.rig, o.id, k)
    const { figure, mesh: body, solid, own, mats } = bodyOf(rigObj, skins, worn.map((w) => tx.obj(w.id)), kind === "trousers", o.id), fabric = fabricOf(p.fabric ?? def.fabric), thick = p.thickness ?? Math.max(0.0012, fabric.thickness), off = (thin ? 0.0015 : fit.off * (kind === "jacket" ? 1.35 : 1)) + thick
    const made = wear().garment(figure, { kind, sleeves: p.sleeves ?? def.sleeves, length: p.length ?? def.length, neck: p.neck, off, flare: fit.flare, hang: fit.hang }, p.detail)
    if (!made) throw new KultureError("no_effect", `No sale ${def.does} para "${rigObj.id}".`, { path: "garment", hint: thin || kind === "trousers" ? "Hace falta que su esqueleto tenga esos brazos o piernas." : "Prueba con menos `detail`, o mira que la piel esté bien vinculada: look { bones: true }." })
    // La tela de más, a lo ancho: a lo largo solo haría bultos
    let { mesh } = made, x: Float64Array = Float64Array.from(mesh.P), still = true, stretch = 0
    if (!thin && (fit.ease || long)) {
      const { held } = made, r = solver().simulate({ pattern: mesh.withPositions(mesh.P.map((v, i) => (i % 3 === 2 ? v : v * (1 + fit.ease)))), start: x, detail: 0.05, fabric, collider: buildCollider([{ mesh: solid, world: m4.identity() }]), gap: 0.0025 + thick / 2, gravity: [0, 0, -9.81], seconds: long ? 1.6 : 1, self: false, single: true, polish: false, ...(held ? { pin: (_q: Vec3, o: Vec3) => (held(o) ? o : null) } : {}) })
      mesh = r.pattern
      x = r.positions
      still = r.stats.still
      stretch = r.stats.stretch
    }
    // Con los pesos de la piel que tiene debajo se deshace la postura: puesta así, vuelve a quedar como se cortó
    const sheet = mesh.withPositions(Array.from(x)), one = spread(sheet, weightsLater().carriedWeights(body, own, sheet), long ? 14 : 6, rigObj.rig.bones.length), calm = moved(x.map((v) => v * k), one, mats, true)
    // Redondeada: con la rejilla a la vista se le notarían las caras en las sombras
    const fine = solver().rounded(mesh, calm), soft = between(one, fine.ends)
    clear(body.withPositions(Array.from(moved(body.P.map((v) => v * k), own, mats, true))), fine.x, (0.0035 + thick / 2) * k, 0.04 * k)
    // Los pesos y el dibujo son los mismos por las dos caras
    const out = thicken(fine.mesh, fine.x, thick * k), rest = out.mesh, half = fine.mesh.nv, twice = Math.round(rest.nv / half), weights: Weights = { idx: new Uint16Array(rest.nv * 4), w: new Float32Array(rest.nv * 4) }
    for (let i = 0; i < twice; i++) weights.idx.set(soft.idx, i * half * 4), weights.w.set(soft.w, i * half * 4)
    tx.update(o.id, { mesh: rest })
    tx.update(o.id, { skin: ownWeights(tx.obj(o.id), rigObj, weights, m4.identity(), skins.every((x) => tx.obj(x.id).skin?.full) ? { full: 1, mid: sharedOut(body.withPositions(Array.from(body.P, (v) => v * k)), own, rigObj.rig.bones.length, m4.identity())?.mid } : {}), pattern: { P: Array.from(out.pattern, (v) => v * k), FV: rest.FV } })
    if (p.tuck) tuck(tx, skins, fine.mesh.withPositions(Array.from(fine.x, (v) => v / k)), o.id, k, Math.min(0.007, 0.5 * off))
    if (stretch > 0.08) tx.warnings.push(`"${o.id}" le queda pequeña: tira un ${Math.round(stretch * 100)} %. Prueba con fit: "loose".`)
    tx.focus(o.id)
    return { id: o.id, rig: rigObj.id, garment: kind, faces: rest.nf, still, stretch: `${r3(stretch * 100)} %` }
  },
})
