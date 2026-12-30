// Caras: rig.face le da a una cabeza todo lo que hace falta para gesticular (boca que se abre, dientes, párpados, ojos que giran y sus gestos),
// anim.face le pone una cara y anim.say la hace hablar. Dónde caen las cosas lo dicen los ojos y la boca; las cuentas, en src/rig/face.ts.

import { type Mat4, type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { defineOp, runOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, type State, isShown, neutralMesh, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { Play } from "../core/motion.ts"
import type { Morph, Morphs } from "../core/morph.ts"
import { timeLength } from "../core/time.ts"
import { trianglesOf, type PolyMesh } from "../mesh/mesh.ts"
import { quadSphere } from "../mesh/primitives.ts"
import { Probe } from "../query/probe.ts"
import { type Bone, type Clip, type Key, type Pose, type Quat, type RigDef, qaxis, qconj, qmul, qnorm } from "../rig/rig.ts"
import { isRestPose, skinnedBy } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { restsOf } from "../rig/fingers.ts"
import { DEEP, type Eye, type Face, MOODS, type Mood, SHUT, fieldsOf, jawMove, lidMesh, mouthing, seam, slit, spreadOut, suffix, teethMesh } from "../rig/face.ts"
import { REST, isEnglish, speechOf } from "../rig/speech.ts"
import { matched } from "../sound/align.ts"
import { loadSound } from "../sound/files.ts"
import { rigObject } from "./rig.ts"

type Rig = Obj & { rig: RigDef }
type Box = { min: Vec3; max: Vec3 }
const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1]
/** El texto tal como se escribió, palabra a palabra con sus signos, y cuándo suena cada una (un número escrito con cifras son varias de las que suenan). */
function saying(text: string, words: readonly { start: number; end: number }[], lang?: "es" | "en"): NonNullable<Play["says"]> {
  const out: { text: string; start: number; end: number }[] = []
  let k = 0
  for (const token of text.trim().split(/\s+/)) {
    const n = speechOf(token, { lang: lang ?? (isEnglish(text) ? "en" : "es") }).words.length, last = out[out.length - 1]
    // Un signo suelto va con lo de delante
    if (!n || k + n > words.length) { if (last) last.text += ` ${token}`; continue }
    out.push({ text: token, start: round4(words[k].start), end: round4(words[k + n - 1].end) })
    k += n
  }
  return out
}
const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))
const boxed = (P: readonly Vec3[]): Box => P.reduce<Box>((b, p) => ({ min: b.min.map((x, i) => Math.min(x, p[i])) as Vec3, max: b.max.map((x, i) => Math.max(x, p[i])) as Vec3 }), { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] })
const sized = (b: Box): Vec3 => v3.sub(b.max, b.min), midst = (b: Box): Vec3 => v3.scale(v3.add(b.min, b.max), 0.5)

// ------------------------------------------------------------------ dónde está cada cosa

/** De la malla de un objeto al espacio de su esqueleto (en reposo), y sus vértices ahí. */
const spaceOf = (state: State, o: Obj, rig: Obj | null): Mat4 => (o.skin && rig && o.skin.rig === rig.id ? (o.skin.bind as unknown as Mat4) : m4.mul(rig ? m4.invert(worldMatrix(state, rig)) : m4.identity(), worldMatrix(state, o)))
const pointsOf = (m: PolyMesh, T: Mat4): Vec3[] => Array.from({ length: m.nv }, (_, v) => m4.point(T, m.vert(v)))
/** Los bultos redondos que hay delante en una cabeza: sus ojos, y lo pequeño que lleve cada uno pegado (el iris, un brillo). */
function eyesIn(state: State, head: Obj, rig: Obj | null, skull: Box): { eye: Eye; ids: string[] }[] {
  const size = sized(skull), mid = midst(skull), near = [...state.objects.values()].flatMap((o) => {
    if (o.kind !== "mesh" || !o.mesh || o.id === head.id || !isShown(state, o)) return []
    const box = boxed(pointsOf(neutralMesh(o), spaceOf(state, o, rig))), s = sized(box), c = midst(box)
    return [0, 1, 2].every((k) => c[k] > skull.min[k] - 0.15 * size[k] && c[k] < skull.max[k] + 0.15 * size[k]) && c[1] < mid[1] ? [{ o, c, s, r: Math.max(...s) / 2 }] : []
  })
  const round = near.filter((x) => Math.min(...x.s) > 0.68 * Math.max(...x.s) && x.r > 0.03 * size[0] && x.r < 0.34 * size[0] && x.c[2] > skull.min[2] + 0.25 * size[2]).sort((a, b) => b.r - a.r)
  let pair: typeof round = []
  for (const a of round) for (const b of round) if (!pair.length && a.c[0] > b.c[0] && Math.abs(a.c[0] + b.c[0] - 2 * mid[0]) < 0.12 * size[0] && Math.abs(a.c[2] - b.c[2]) < 0.08 * size[2] && Math.abs(a.r - b.r) < 0.25 * a.r && a.c[0] - b.c[0] > 1.2 * a.r) pair = [a, b]
  if (!pair.length) pair = round.filter((x) => Math.abs(x.c[0] - mid[0]) < 0.06 * size[0]).slice(0, 1)
  return pair.map((x, i) => ({ eye: { at: x.c, r: x.r, side: pair.length > 1 ? (i ? -1 : 1) : 0 }, ids: [x.o.id, ...near.filter((n) => !pair.includes(n) && v3.dist(n.c, x.c) < 1.3 * x.r && n.r < 1.15 * x.r).map((n) => n.o.id)] }))
}

/** Un gesto como forma clave de una malla. `T`: de la malla al esqueleto. */
function morphOf(m: PolyMesh, T: Mat4, field: (p: Vec3) => Vec3, tiny: number): Morph {
  const back = m4.invert(T), at: number[] = [], d: number[] = []
  for (let v = 0; v < m.nv; v++) {
    const q = field(m4.point(T, m.vert(v)))
    if (Math.abs(q[0]) + Math.abs(q[1]) + Math.abs(q[2]) < tiny) continue
    at.push(v)
    d.push(...m4.dir(back, q))
  }
  return { at, d }
}

defineOp({
  name: "rig.face",
  label: "Dar vida a una cara",
  summary:
    "Prepara una cabeza para gesticular y hablar: encuentra sus ojos, le abre la boca (con dientes y lengua), le pone párpados que se cierran sobre los ojos, hace que estos giren y crea sus gestos (sonrisa, cejas, ceño, vocales…), que mueven también las cejas o el bigote que lleve pegados. Después, anim.face { mood } le pone una cara, anim.say { text } la hace hablar y, al mirar algo, van también los ojos. Mira al frente (−Y).",
  params: {
    target: S.ref("La malla de la cabeza (o del cuerpo entero, si es una pieza)."),
    rig: S.ref("Su esqueleto, si no está vinculada todavía. Sin ninguno, se le hace uno.", { optional: true }),
    eyes: S.any('Sus ojos: los objetos ["ojo-l", "ojo-r"], o sus centros en el mundo si van pintados. Sin decirlo, los busca: dos bolas delante.', { optional: true, names: "object" }),
    mouth: S.obj({ at: S.vec3("Centro de la boca, en el mundo.", { optional: true }), width: S.num("Metros de una comisura a la otra.", { optional: true, min: 1e-4 }) }, "Dónde va la boca. Sin decirlo, a la distancia de los ojos que tiene en una cara humana.", { optional: true }),
    cut: S.bool("Abrirle la boca. Con false se queda la piel entera: para un hocico o una boca ya hecha.", { default: true }),
    teeth: S.bool("Dientes y lengua.", { default: true }),
    lids: S.bool("Párpados.", { default: true }),
    lips: S.mat("Material de los labios. Sin él, del color de la piel.", { optional: true }),
    follow: S.refs("Lo que va pegado a la cara y se mueve con ella (cejas, bigote). Sin decirlo, lo pequeño que haya delante.", { optional: true }),
  },
  examples: [{ target: "cabeza" }, { target: "cabeza", eyes: ["ojo-l", "ojo-r"], mouth: { at: [0, -0.1, 1.55], width: 0.055 }, lips: "labios" }],
  run(tx, p) {
    let head = tx.meshObj(p.target)
    if (head.clay) throw new KultureError("clay_locked", `"${head.id}" todavía es arcilla: su malla se rehace cada vez.`, { hint: "clay.bake la convierte en malla.", example: { op: "clay.bake", target: head.id } })
    if (head.morphs?.keys["parpado.l"]) return hang(tx, head, p)
    if (head.morphs?.keys.abre) throw new KultureError("no_effect", `"${head.id}" ya tiene cara.`, { path: "target", hint: "anim.face { mood } y anim.say { text } la usan; morph.edit cambia un gesto." })
    const near = p.rig ?? head.skin?.rig ?? null
    let rig = near === null ? null : (rigObject(tx, near) as Rig)
    if (rig && !isRestPose(rig.rig.pose)) throw new KultureError("bad_params", `"${rig.id}" está posado: la cara se hace en reposo.`, { path: "target", example: { op: "rig.pose", target: rig.id, reset: true } })
    const wholly = new Set([head.id]), T0 = spaceOf(tx.state, head, rig), mesh0 = neutralMesh(head), P0 = pointsOf(mesh0, T0)
    // De un cuerpo entero, solo la cabeza
    const skullBone = rig ? (bodyOf(rig.rig)?.neck.at(-1) ?? rig.rig.bones.find((b) => /cabeza|head|skull|craneo/i.test(b.name))?.name) : undefined, sk = head.skin, k = skullBone === undefined ? -1 : rig!.rig.bones.findIndex((b) => b.name === skullBone)
    const mostly = sk && k >= 0 && sk.n === mesh0.nv ? P0.filter((_, v) => [0, 1, 2, 3].reduce((n, j) => n + (sk.idx[v * 4 + j] === k ? sk.w[v * 4 + j] : 0), 0) > 0.5) : [], skull = boxed(mostly.length > 50 ? mostly : P0), size = sized(skull)
    const W0 = rig ? worldMatrix(tx.state, rig) : m4.identity(), into = m4.invert(W0), metre = v3.len(m4.dir(W0, Z))

    // ---- los ojos
    let eyes: { eye: Eye; ids: string[] }[]
    if (p.eyes === undefined) eyes = eyesIn(tx.state, head, rig, skull)
    else {
      const list: unknown[] = isPoint(p.eyes) || typeof p.eyes === "string" ? [p.eyes] : Array.isArray(p.eyes) ? p.eyes : []
      if (!list.length || list.length > 2) throw new KultureError("bad_params", "`eyes` son uno o dos objetos, o uno o dos puntos del mundo.", { path: "eyes", received: p.eyes, example: { eyes: ["ojo-l", "ojo-r"] } })
      const some = list.map((e, i) => {
        if (isPoint(e)) return { at: m4.point(into, e), r: 0, ids: [] as string[] }
        if (typeof e !== "string") throw new KultureError("bad_params", "Cada ojo es el id de un objeto o un punto [x, y, z].", { path: `eyes[${i}]`, received: e })
        const o = tx.meshObj(e), b = boxed(pointsOf(neutralMesh(o), spaceOf(tx.state, o, rig)))
        return { at: midst(b), r: Math.max(...sized(b)) / 2, ids: [o.id] }
      }).sort((a, b) => b.at[0] - a.at[0]), known = eyesIn(tx.state, head, rig, skull)
      eyes = some.map((e, i) => ({ eye: { at: e.at, r: e.r, side: some.length > 1 ? (i ? -1 : 1) : 0 }, ids: [...new Set([...e.ids, ...(known.find((x) => x.ids[0] === e.ids[0])?.ids ?? [])])] }))
    }
    if (!eyes.length) throw new KultureError("not_found", `No encuentro los ojos de "${head.id}".`, { path: "eyes", hint: "Son dos bolas delante de la cabeza, una a cada lado: di cuáles, eyes: [\"ojo-l\", \"ojo-r\"], o sus centros si van pintados. Mira hacia −Y: si no, gírala antes.", example: { op: "rig.face", target: head.id, eyes: [[0.032, -0.09, 1.66], [-0.032, -0.09, 1.66]] } })
    const between = v3.scale(eyes.reduce((a, e) => v3.add(a, e.eye.at), [0, 0, 0] as Vec3), 1 / eyes.length), gap = eyes.length > 1 ? eyes[0].eye.at[0] - eyes[1].eye.at[0] : Math.max(1.6 * eyes[0].eye.r, 0.36 * size[0])
    if (!(gap > 0.02 * size[0])) throw new KultureError("bad_params", "Los dos ojos están en el mismo sitio.", { path: "eyes" })

    // ---- la boca
    const tri0 = trianglesOf(mesh0, 180), skin = new Probe(tri0.positions, tri0.normals, T0), touch = (x: number, z: number): Vec3 | null => skin.cast([x, skull.min[1] - size[1] - 1e-3, z], [0, 1, 0])?.point ?? null
    const asked = p.mouth?.at ? m4.point(into, p.mouth.at) : null, high = asked ? asked[2] : Math.max(between[2] - 1.06 * gap, skull.min[2] + 0.12 * size[2]), width = p.mouth?.width !== undefined ? p.mouth.width / metre : Math.min(0.82 * gap, 0.5 * size[0]), found = touch(asked ? asked[0] : between[0], high)
    if (!found || (asked && v3.dist(found, asked) > 1.5 * width + 0.1 * size[1])) throw new KultureError("not_found", `Delante de ${JSON.stringify(rv(m4.point(W0, [asked ? asked[0] : between[0], found?.[1] ?? skull.min[1], high])))} no hay cara donde poner la boca.`, { path: "mouth", hint: "Di dónde va: mouth: { at: [x, y, z], width }." })
    const face: Face = { eyes: eyes.map((e) => ({ ...e.eye, r: e.eye.r || 0.2 * gap })), mouth: { at: found, width }, gap, back: Math.max(width, skull.max[1] - found[1]) }

    // ---- su esqueleto
    const only = new Set<string>([head.id])
    if (!rig) {
      const made = runOp(tx, tx.state, { op: "rig.create", name: `huesos ${head.name}`, bones: [{ name: "cabeza", head: [between[0], midst(skull)[1], skull.min[2] + 0.15 * size[2]], tail: [between[0], midst(skull)[1], skull.max[2]], rigid: true }] }, "el esqueleto de la cara", only).out as { id: string }
      rig = rigObject(tx, made.id) as Rig
      runOp(tx, tx.state, { op: "rig.bind", target: head.id, rig: rig.id, mode: "rigid", bone: "cabeza" }, "vincular la cabeza", new Set([head.id, rig.id]))
    } else if (!head.skin) runOp(tx, tx.state, { op: "rig.bind", target: head.id, rig: rig.id, ...(skullBone ? { mode: "rigid", bone: skullBone } : { mode: "auto" }) }, "vincular la cabeza", new Set([head.id, rig.id]))
    rig = rigObject(tx, rig.id) as Rig
    // Si se acaba de hacer, su origen es otro: todo pasa a su espacio
    const W = worldMatrix(tx.state, rig), move = m4.mul(m4.invert(W), W0), to = (q: Vec3): Vec3 => m4.point(move, q), F: Face = { ...face, eyes: face.eyes.map((e) => ({ ...e, at: to(e.at) })), mouth: { at: to(face.mouth.at), width } }, M = m4.point(W, F.mouth.at)
    const bone = skullBone ?? (tx.obj(head.id).skin!.bone ?? "cabeza")
    const paint = (name: string, def: Record<string, unknown>): string => { if (!tx.materials.has(name)) runOp(tx, tx.state, { op: "material.create", name, ...def }, `el material «${name}»`, only); return name }

    // ---- abrirle la boca
    head = tx.meshObj(head.id)
    const told = tx.warnings.length
    if (p.cut) {
      const T = tx.obj(head.id).skin!.bind as unknown as Mat4, back = m4.invert(T), local = m4.point(back, F.mouth.at), unit = v3.len(m4.dir(back, X))
      // Piel fina alrededor, para que se estire sin picos
      for (const [r, edge] of [[2.3, 0.15], [0.95, 0.06]]) runOp(tx, tx.state, { op: "mesh.refine", target: head.id, size: edge * width * unit, faces: { near: local, radius: r * width * unit } }, "afinar la piel de la boca", only)
      const front = m4.dir(W, [0, -1, 0]), put = (outline: [number, number][], more: Record<string, unknown>): unknown => runOp(tx, tx.state, { op: "mesh.imprint", target: head.id, outline: { points: outline.map(([x, z]) => [x * metre, z * metre]) }, at: M, facing: front, wrap: false, ...more }, "abrir la boca", only)
      if (p.lips) put(slit(1.1 * width, 0.3), { tag: "labios", material: p.lips })
      put(slit(width), { depth: -DEEP * width * metre, tag: "boca", material: paint("boca", { color: "#4a1416", roughness: 0.45 }) })
      head = tx.meshObj(head.id)
      // El dibujo entra derecho por donde mira la piel, que suele estar inclinada: el fondo se pone a la altura de los labios, y más ancho
      const T2 = head.skin!.bind as unknown as Mat4, inv = m4.invert(T2), deep = new Set<number>(), m = head.mesh
      for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "boca") for (const v of m.face(f)) deep.add(v)
      const spots = new Map([...deep].map((v) => [v, m4.point(T2, m.vert(v))])), end = boxed([...spots.values()]), mid = midst(end), grow = (0.8 * width) / Math.max(1e-9, end.max[0] - end.min[0]), P = [...m.P]
      for (const [v, q] of spots) m4.point(inv, [F.mouth.at[0] + (q[0] - mid[0]) * grow, F.mouth.at[1] + DEEP * width, F.mouth.at[2] - 0.008 * width + (q[2] - mid[2]) * 1.6]).forEach((x, c) => (P[v * 3 + c] = x))
      // Los labios, juntos: la rendija hacía falta para cortar, y dejaba ver una raya de dientes
      const lip = new Set<number>()
      for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "boca.side") for (const v of m.face(f)) if (!deep.has(v)) lip.add(v)
      for (const v of lip) { const q = m4.point(T2, m.vert(v)), z = F.mouth.at[2] + width * seam((2 * (q[0] - F.mouth.at[0])) / width); m4.point(inv, [q[0], q[1], z + 0.12 * (q[2] - z)]).forEach((x, c) => (P[v * 3 + c] = x)) }
      tx.setMesh(head.id, m.withPositions(P))
      head = tx.meshObj(head.id)
      // Que la malla cambia aquí ya se sabe: es lo que se ha pedido
      tx.warnings.push(...tx.warnings.splice(told).filter((w) => !w.includes("se ha vuelto a vincular")))
    }

    // ---- ojos que giran, y sus párpados
    const bones: Bone[] = [...rig.rig.bones], out: string[] = [], free = (name: string): string => { let n = name; for (let j = 2; bones.some((b) => b.name === n); j++) n = name.replace(/(\.[lr])?$/, (s) => `-${j}${s}`); return n }
    const rests: { id: string; bone: string }[] = [], piece = (name: string, mesh: PolyMesh, materials: string[], on: string, smooth: number): Obj => { const o = tx.add({ name, kind: "mesh", mesh, materials, parent: rig!.id, smooth }); rests.push({ id: o.id, bone: on }); out.push(o.id); wholly.add(o.id); return o }
    F.eyes.forEach((e, i) => {
      const { ids } = eyes[i], tag = suffix(e.side), put = (name: string): string => { const n = free(`${name}${tag}`); bones.push({ name: n, parent: bone, head: e.at, tail: v3.add(e.at, [0, -e.r, 0]), apart: true }); return n }
      if (!ids.length) return
      const turns = put("ojo")
      for (const id of ids) rests.push({ id, bone: turns }), wholly.add(id)
      if (!p.lids) return
      const paintOf = skinAround(tx.meshObj(head.id), F, e)
      piece(`parpado${tag}`, lidMesh(e, true), paintOf, put("parpado"), 50)
      piece(`parpado bajo${tag}`, lidMesh(e, false), paintOf, put("parpado-bajo"), 50)
    })
    tx.update(rig.id, { rig: { ...rig.rig, bones } })

    // ---- los gestos, en la cabeza y en lo que lleve pegado
    const fields = fieldsOf(F), tiny = 1e-5 * width, morphed = (id: string, some: { readonly [name: string]: (q: Vec3) => Vec3 }): string[] => {
      const o = tx.meshObj(id), T = spaceOf(tx.state, o, rig), keys: { [name: string]: Morph } = { ...(o.morphs?.keys as Morphs["keys"]) }, made: string[] = []
      for (const [name, field] of Object.entries(some)) { const key = morphOf(o.mesh, T, field, tiny); if (key.at.length) (keys[name] = key), made.push(name) }
      if (made.length) tx.update(id, { morphs: { mesh: o.mesh, keys, on: o.morphs?.on ?? {} } })
      return made
    }
    const made = morphed(head.id, fields), stuck: string[] = p.follow ?? [...tx.objects.values()].filter((o) => {
      if (o.kind !== "mesh" || !o.mesh || wholly.has(o.id) || o.clay || !isShown(tx.state, o) || (o.skin && o.skin.rig !== rig!.id)) return false
      const b = boxed(pointsOf(neutralMesh(o), spaceOf(tx.state, o, rig))), c = midst(b), s = sized(b)
      return Math.max(...s) < 0.75 * size[0] && Math.abs(c[0] - F.mouth.at[0]) < 1.1 * gap && c[2] > F.mouth.at[2] - 1.4 * width && c[2] < F.eyes[0].at[2] + 1.1 * gap && c[1] < F.mouth.at[1] + 0.9 * gap && c[1] > F.mouth.at[1] - gap
    }).map((o) => o.id)
    for (const id of stuck) {
      const o = tx.meshObj(id)
      if (!o.skin) rests.push({ id, bone })
    }
    for (const x of rests) runOp(tx, tx.state, { op: "rig.bind", target: x.id, rig: rig.id, mode: "rigid", bone: x.bone }, `vincular "${x.id}"`, new Set([x.id, rig.id]))
    const along = stuck.filter((id) => !tx.obj(id).clay && morphed(id, fields).length)
    if (p.cut && p.teeth) {
      const white = paint("dientes", { color: "#ece5d6", roughness: 0.22 }), pink = paint("lengua", { color: "#a8484c", roughness: 0.4 }), jaw = { abre: jawMove(F) }, tongue = quadSphere(1, 10), at = F.mouth.at
      const low = [piece("dientes arriba", teethMesh(F, true), [white], bone, 40), piece("dientes abajo", teethMesh(F, false), [white], bone, 40), piece("lengua", tongue.withPositions(Array.from({ length: tongue.nv }, (_, v) => { const [x, y, z] = tongue.vert(v), u = Math.max(0, y + 0.2); return [at[0] + 0.25 * width * x * (1 - 0.12 * u), at[1] + 0.31 * width + 0.2 * width * y, at[2] + 0.005 * width + 0.06 * width * z] }).flat()), [pink], bone, 180)]
      for (const o of low) runOp(tx, tx.state, { op: "rig.bind", target: o.id, rig: rig.id, mode: "rigid", bone }, `vincular "${o.id}"`, new Set([o.id, rig.id]))
      for (const o of low.slice(1)) morphed(o.id, jaw)
    }
    tx.focus(M)
    return { id: rig.id, head: head.id, eyes: eyes.map((e) => ({ at: rv(m4.point(W0, e.eye.at)), ...(e.ids.length ? { objects: e.ids } : { painted: true }) })), mouth: { at: rv(M), width: r3(width * metre) }, morphs: made, ...(out.length ? { made: out } : {}), ...(along.length ? { follow: along } : {}), moods: Object.keys(MOODS) }
  },
})

/** Una cabeza de head.create ya trae boca, párpados y gestos: falta colgarla de su esqueleto, con los ojos en sus huesos. */
function hang(tx: Tx, head: Obj & { mesh: PolyMesh }, p: { rig?: string; eyes?: unknown; mouth?: unknown; lips?: unknown; follow?: string[] }): Record<string, unknown> {
  for (const k of ["eyes", "mouth", "lips"] as const) if (p[k] !== undefined) throw new KultureError("bad_params", `"${head.id}" es de head.create: ya tiene su boca y sus ojos.`, { path: k, hint: "Se cambian al crearla: head.create { face, eye, lips }." })
  const kids = [...tx.objects.values()].filter((o) => o.kind === "mesh" && o.id !== head.id && o.id.startsWith(`${head.id}-`) && (o.parent === head.id || o.skin)), ball = (tag: string): Obj | undefined => kids.find((o) => o.id === `${head.id}-ojo.${tag}`), only = new Set<string>([head.id])
  let id = p.rig ?? head.skin?.rig ?? null
  if (id === null) {
    const b = boxed(pointsOf(neutralMesh(head), worldMatrix(tx.state, head))), mid = midst(b), size = sized(b)
    id = (runOp(tx, tx.state, { op: "rig.create", name: `huesos ${head.name}`, bones: [{ name: "cabeza", head: [mid[0], mid[1], b.min[2] + 0.35 * size[2]], tail: [mid[0], mid[1], b.max[2]], rigid: true }] }, "el esqueleto de la cara", only).out as { id: string }).id
  }
  const rig = rigObject(tx, id) as Rig, W = worldMatrix(tx.state, rig), inv = m4.invert(W)
  if (!isRestPose(rig.rig.pose)) throw new KultureError("bad_params", `"${rig.id}" está posado: la cara se hace en reposo.`, { path: "target", example: { op: "rig.pose", target: rig.id, reset: true } })
  if (rig.rig.bones.some((b) => b.apart && /^ojo\.[lr]$/.test(b.name))) throw new KultureError("no_effect", `"${rig.id}" ya tiene cara.`, { path: "target", hint: "anim.face { mood } y anim.say { text } la usan." })
  const skull = bodyOf(rig.rig)?.neck.at(-1) ?? rig.rig.bones.find((b) => /cabeza|head|skull|craneo/i.test(b.name))?.name ?? rig.rig.bones[0].name, bones: Bone[] = [...rig.rig.bones], turns = new Map<string, string>()
  for (const tag of ["l", "r"]) {
    const o = ball(tag)
    if (!o?.mesh) throw new KultureError("not_found", `No encuentro "${head.id}-ojo.${tag}".`, { path: "target", hint: "head.create hace los dos ojos con ese nombre: no los renombres antes de rig.face." })
    const M = m4.mul(inv, worldMatrix(tx.state, o)), at = m4.point(M, [0, 0, 0]), r = Math.max(...sized(boxed(pointsOf(neutralMesh(o), M)))) / 2
    bones.push({ name: `ojo.${tag}`, parent: skull, head: at, tail: v3.add(at, [0, -r, 0]), apart: true })
    turns.set(tag, `ojo.${tag}`)
  }
  tx.update(rig.id, { rig: { ...rig.rig, bones } })
  const bind = (target: string, more: object): void => void runOp(tx, tx.state, { op: "rig.bind", target, rig: rig.id, ...more }, `vincular "${target}"`, new Set([target, rig.id, head.id]))
  if (!head.skin) bind(head.id, rig.rig.bones.length > 2 ? { mode: "auto" } : { bone: skull })
  for (const o of kids) { const eye = /-(?:ojo|iris|cornea)\.([lr])$/.exec(o.id); bind(o.id, { bone: eye ? turns.get(eye[1])! : skull }) }
  for (const f of p.follow ?? []) bind(f, { bone: skull })
  tx.focus(head.id)
  return { id: rig.id, head: head.id, bone: skull, eyes: [...turns.values()], morphs: Object.keys(head.morphs!.keys).filter((n) => n !== "parpado-medio.l" && n !== "parpado-medio.r"), moods: Object.keys(MOODS) }
}

/** De qué material es la piel que rodea un ojo. */
function skinAround(head: Obj & { mesh: PolyMesh }, _F: Face, e: Eye): string[] {
  const m = head.mesh, T = head.skin!.bind as unknown as Mat4, votes = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) { const v = m.FV[m.FO[f]], d = v3.dist(m4.point(T, m.vert(v)), e.at) / e.r; if (d < 1.9) votes.set(m.FM[f], (votes.get(m.FM[f]) ?? 0) + 1) }
  const slot = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0, id = head.materials[Math.min(slot, head.materials.length - 1)]
  return id === undefined ? [] : [id]
}

// ------------------------------------------------------------------ usarla

/** Las piezas de la cara de un personaje: las mallas con gestos, los huesos de sus ojos y párpados y el de la cabeza. */
export function faceOf(state: State, rig: Rig): { meshes: { id: string; names: ReadonlySet<string> }[]; upper: string[]; lower: string[]; eyes: string[]; head: string | null; soft: boolean } {
  const { bones } = rig.rig, of = (re: RegExp): string[] => bones.filter((b) => b.apart && re.test(b.name)).map((b) => b.name), upper = of(/^parpado(-\d+)?(\.|$)/), eyes = of(/^ojo(-\d+)?(\.|$)/)
  const meshes = skinnedBy(state, rig.id).filter((o) => o.morphs && Object.keys(o.morphs.keys).length).map((o) => ({ id: o.id, names: new Set(Object.keys(o.morphs!.keys)) }))
  // `soft`: los párpados son de la propia piel (head.create) y se cierran con sus formas, no con huesos
  return { meshes, soft: meshes.some((m) => m.names.has("parpado.l")), upper, lower: of(/^parpado-bajo(-\d+)?(\.|$)/), eyes, head: bones.find((b) => b.name === (upper[0] ?? eyes[0]))?.parent ?? bodyOf(rig.rig)?.neck.at(-1) ?? bones.find((b) => /cabeza|head/i.test(b.name))?.name ?? null }
}
type Parts = ReturnType<typeof faceOf>
/** El personaje de una orden, dicho por su esqueleto o por cualquiera de sus mallas; con cara. */
function facedRig(tx: Tx, target: string): { rig: Rig; parts: Parts } {
  const o = tx.obj(target), rig = rigObject(tx, o.skin?.rig ?? o.id) as Rig, parts = faceOf(tx.state, rig)
  if (!parts.meshes.some((m) => m.names.has("abre"))) throw new KultureError("not_found", `"${rig.id}" no tiene cara preparada.`, { path: "target", hint: "rig.face { target: la malla de su cabeza } se la hace: ojos, boca, párpados y gestos.", example: { op: "rig.face", target: skinnedBy(tx.state, rig.id)[0]?.id ?? "cabeza" } })
  return { rig, parts }
}
/** Un giro alrededor de un eje del esqueleto, como va en una pose. */
const spun = (rest: Quat, axis: Vec3, deg: number): Quat => qnorm(qmul(qconj(rest), qmul(qaxis(axis, deg), rest)))
/** Los párpados así de cerrados. Cerrados del todo no se inclinan: no casarían. */
const lidPose = (parts: Parts, rests: ReadonlyMap<string, Quat>, [up, low]: readonly [number, number], slant = 0): Pose => {
  const put = (names: readonly string[], deg: number, lean: number) => names.map((b) => [b, { q: qnorm(qmul(spun(rests.get(b)!, Y, -lean * (/\.r$/.test(b) ? -1 : /\.l$/.test(b) ? 1 : 0)), spun(rests.get(b)!, X, deg))) }] as const)
  return Object.fromEntries([...put(parts.upper, SHUT.upper * up, slant * Math.max(0, 1 - Math.max(0, up))), ...put(parts.lower, SHUT.lower * low, 0)])
}
/** Los pesos de unos gestos en cada malla que los tenga. */
const worn = (parts: Parts, said: { readonly [name: string]: number }): { [mesh: string]: { [name: string]: number } } => Object.fromEntries(parts.meshes.map((m) => [m.id, spreadOut(said, m.names).on]))
/** Los párpados así de cerrados, cuando son formas de la piel. */
const lidWorn = (parts: Parts, [up, low]: readonly [number, number], slant = 0): { [name: string]: number } => (parts.soft ? { ...(up ? { parpado: round4(up) } : {}), ...(low ? { "parpado-bajo": round4(low) } : {}), ...(slant ? { inclina: round4(slant / 14) } : {}) } : {})
const round4 = (x: number): number => Math.round(x * 1e4) / 1e4

/** Guarda una animación suya con ese nombre, o con otro si ya hay una distinta. */
function keepClip(tx: Tx, id: string, name: string, clip: Clip): string {
  const { rig } = rigObject(tx, id) as Rig, same = (n: string): boolean => JSON.stringify(rig.clips[n]) === JSON.stringify(clip)
  let n = name
  for (let k = 2; rig.clips[n] && !same(n); k++) n = `${name}.${k}`
  if (!rig.clips[n]) tx.update(id, { rig: { ...rig, clips: { ...rig.clips, [n]: clip } } })
  return n
}
function addPlay(tx: Tx, id: string, play: Play): void {
  const o = rigObject(tx, id) as Rig, plays = [...(o.motion?.plays ?? []), play].sort((a, b) => a.start - b.start)
  tx.update(id, { motion: { ...o.motion, plays } })
}

/** Un número de 0 a 1 que siempre sale igual: para que parpadear no sea un metrónomo. */
const chance = (n: number): number => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
/** Parpadear y mover un poco los ojos, sin fin. Se suma a lo que haga. */
function alive(tx: Tx, id: string, parts: Parts): void {
  const o = rigObject(tx, id) as Rig
  if ((!parts.upper.length && !parts.eyes.length && !parts.soft) || o.motion?.plays?.some((p) => p.clip.startsWith("vida"))) return
  const rests = restsOf(o.rig), long = 27, blinks: number[] = [], darts: { t: number; yaw: number; pitch: number }[] = [{ t: 0, yaw: 0, pitch: 0 }]
  for (let t = 1.4, n = 1; t < long - 1; n++) { blinks.push(t); if (chance(n) > 0.86) blinks.push(t + 0.32); t += 1.9 + 3.6 * chance(n + 40) }
  for (let t = 0.9, n = 1; t < long - 1.5; n++) { const home = n % 3 === 0; darts.push({ t, yaw: home ? 0 : 7 * (chance(n + 80) - 0.5), pitch: home ? 0 : 4 * (chance(n + 120) - 0.5) }); t += 0.5 + 1.9 * chance(n + 160) }
  darts.push({ t: long - 0.8, yaw: 0, pitch: 0 })
  const lid = (t: number): number => Math.max(0, ...blinks.map((b) => (t <= b || t >= b + 0.24 ? 0 : t < b + 0.07 ? (t - b) / 0.07 : t < b + 0.11 ? 1 : 1 - (t - b - 0.11) / 0.13)))
  const gaze = (t: number): { yaw: number; pitch: number } => { const k = darts.findLastIndex((d) => d.t <= t), a = darts[Math.max(0, k - 1)], b = darts[Math.max(0, k)], u = Math.min(1, (t - b.t) / 0.05); return { yaw: a.yaw + (b.yaw - a.yaw) * u, pitch: a.pitch + (b.pitch - a.pitch) * u } }
  const times = [...new Set([0, long, ...blinks.flatMap((b) => [b, ...(parts.soft ? [b + 0.035] : []), b + 0.07, b + 0.11, ...(parts.soft ? [b + 0.15, b + 0.195] : []), b + 0.24]), ...darts.flatMap((d) => [d.t, d.t + 0.05])].map(round4))].sort((a, b) => a - b).filter((t) => t < long)
  const keys = times.map((t): Key => { const { yaw, pitch } = gaze(t), k = lid(t); return { t, ease: "linear", pose: { ...(k ? lidPose(parts, rests, [k, 0.6 * k]) : {}), ...(yaw || pitch ? Object.fromEntries(parts.eyes.map((b) => [b, { q: qnorm(qmul(spun(rests.get(b)!, Z, yaw), spun(rests.get(b)!, X, pitch))) }])) : {}) }, ...(parts.soft && k ? { morphs: worn(parts, lidWorn(parts, [k, 0])) } : {}) } })
  addPlay(tx, id, { clip: keepClip(tx, id, "vida", { duration: long, loop: true, keys, spare: true }), start: 0, adds: true })
}

const LIDS = S.arr(S.num("De 0, abierto, a 1, cerrado; negativo, más abierto."), "Cuánto se cierran los párpados: [el de arriba, el de abajo].", { optional: true, min: 2, max: 2 })
defineOp({
  name: "anim.face",
  label: "Poner una cara",
  summary: `Un personaje cambia de cara desde un segundo: contento, enfadado, con sueño… Una sustituye a la de antes, fundiéndose; mientras, sigue parpadeando, y puede hablar a la vez (anim.say) sin perderla. Hace falta rig.face antes.`,
  params: {
    target: S.ref("Personaje: su esqueleto o su cabeza."),
    mood: S.enum(Object.keys(MOODS), "Qué cara pone.", { optional: true }),
    strength: S.num("Cuánto se le nota: 0.4, apenas; 1, claro; 1.5, de tebeo.", { default: 1, min: 0, max: 2 }),
    skin: S.any("Gestos sueltos, solos o encima de `mood`: { sonrisa: 0.5, \"cejas.l\": 1 }. Sin lado, los dos.", { optional: true }),
    lids: LIDS,
    start: S.num("Segundo en que empieza a cambiar.", { default: 0, min: 0 }),
    duration: S.num("Lo que tarda en cambiar. Sin decirlo, 0.35; y si empieza en el segundo 0, nada: ya la lleva puesta.", { optional: true, min: 0, max: 60 }),
    until: S.num("Segundo en que lo deja y vuelve a la de antes.", { optional: true, min: 0 }),
    blink: S.bool("Parpadea y mueve los ojos de vez en cuando.", { default: true }),
  },
  examples: [{ target: "ana", mood: "happy" }, { target: "ana", mood: "surprised", start: 2, duration: 0.15, until: 3.5 }, { target: "ana", skin: { "sonrisa.l": 0.8, cejas: 0.4 }, lids: [0.2, 0.1], start: 4 }],
  run(tx, p) {
    const { rig, parts } = facedRig(tx, p.target), mood: Mood = p.mood ? MOODS[p.mood] : { skin: {} }
    if (p.mood === undefined && !p.skin && !p.lids) throw new KultureError("bad_params", "Di qué cara pone: `mood`, `skin` o `lids`.", { path: "mood", hint: `Caras: ${Object.keys(MOODS).join(", ")}.`, example: { op: "anim.face", target: rig.id, mood: "happy" } })
    if (p.until !== undefined && p.until < p.start + 1e-6) throw new KultureError("bad_params", "`until` va después de `start`.", { path: "until" })
    const all = new Set(parts.meshes.flatMap((m) => [...m.names])), own = (p.skin ?? {}) as Record<string, unknown>
    if (typeof own !== "object" || Array.isArray(own) || Object.values(own).some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new KultureError("bad_params", "`skin` es { gesto: cuánto }.", { path: "skin", received: p.skin, example: { skin: { sonrisa: 0.6 } } })
    const { lost } = spreadOut(own as Record<string, number>, all)
    if (lost.length) throw new KultureError("not_found", `"${rig.id}" no tiene el gesto «${lost[0]}».`, { path: `skin.${lost[0]}`, hint: `Tiene: ${[...new Set([...all].map((n) => n.replace(/\.[lr]$/, "")))].join(", ")}.${suggest(lost[0], [...all])}` })
    const said = { ...Object.fromEntries(Object.entries(mood.skin).map(([k, v]) => [k, round4(v * p.strength)])), ...(own as Record<string, number>) }, lids = (p.lids ?? (mood.lids ?? [0, 0]).map((x) => Math.min(1, x * p.strength))) as [number, number], rests = restsOf(rig.rig)
    const clip = keepClip(tx, rig.id, `cara ${p.mood ?? "propia"}`, { duration: 1, loop: true, keys: [{ t: 0, ease: "smooth", pose: lidPose(parts, rests, lids, (mood.slant ?? 0) * p.strength), morphs: worn(parts, { ...lidWorn(parts, lids, (mood.slant ?? 0) * p.strength), ...said }) }], spare: true })
    // Sin las demás animaciones, la de siempre: si no, al poner esta dejaría de sonar
    addPlay(tx, rig.id, { clip, start: p.start, ...(p.until !== undefined ? { end: p.until } : {}), fade: p.duration ?? (p.start > 0 ? 0.35 : 0), ...(p.duration === undefined && !p.start ? { leave: 0.35 } : {}), bones: [...parts.upper, ...parts.lower] })
    if (p.blink && p.mood !== "asleep") alive(tx, rig.id, parts)
    tx.focus(rig.id)
    return { id: rig.id, clip, start: r3(p.start), ...(p.until !== undefined ? { until: r3(p.until) } : {}), skin: said, lids: lids.map(r3), sceneLength: r3(timeLength(tx.state)) }
  },
})

defineOp({
  name: "anim.say",
  label: "Decir algo",
  summary:
    "Un personaje dice un texto: la boca hace cada sonido en su momento (cierra los labios en p, b y m, los redondea en o y u), con las pausas de los signos, y acompaña con la cabeza y las cejas. Se suma a la cara que tenga y a lo que esté haciendo, también andando. Devuelve cuándo dice cada palabra, para casar un gesto con ella. Español o inglés. Hace falta rig.face antes. No pone sonido: es la boca.",
  params: {
    target: S.ref("Personaje: su esqueleto o su cabeza."),
    text: S.str("Lo que dice."),
    start: S.num("Segundo en que empieza. Sin decirlo, cuando acabe lo que ya estuviera diciendo.", { optional: true, min: 0 }),
    rate: S.num("Lo deprisa que habla: 1, normal.", { default: 1, min: 0.3, max: 3 }),
    voice: S.str("La voz grabada que dice ese texto, un archivo de proyectos/ (\"voces/hola.wav\"): cada sonido se casa con cuando se oye, y la voz sale de su boca en el vídeo.", { optional: true }),
    duration: S.num("Segundos que tiene que durar entero. En vez de `rate`; con `voice` sobra.", { optional: true, min: 0.05 }),
    lang: S.enum(["es", "en"], "En qué idioma. Sin decirlo, se mira en el texto.", { optional: true }),
    strength: S.num("Lo que mueve la boca: 0.6, entre dientes; 1.3, exagerado.", { default: 1, min: 0, max: 2 }),
    gestures: S.bool("Acompaña con la cabeza y las cejas.", { default: true }),
    name: S.str("Nombre de la frase. Si ya tiene una así, la sustituye.", { optional: true }),
  },
  examples: [{ target: "ana", text: "Hola, ¿qué tal? Me llamo Ana." }, { target: "ana", text: "¡Cuidado!", start: 4, rate: 1.4 }],
  run(tx, p) {
    const { rig, parts } = facedRig(tx, p.target), plays = rig.motion?.plays ?? [], phrases = plays.filter((x) => x.part?.startsWith("dice"))
    if (p.duration !== undefined && p.rate !== 1) throw new KultureError("bad_params", "Usa `rate` o `duration`, no los dos.", { path: "duration" })
    if (p.voice !== undefined && (p.duration !== undefined || p.rate !== 1)) throw new KultureError("bad_params", "Con `voice` manda la grabación: sobran `rate` y `duration`.", { path: p.duration !== undefined ? "duration" : "rate" })
    const plain = speechOf(p.text, { rate: p.rate, lang: p.lang }), voice = p.voice !== undefined ? loadSound(p.voice, "voice") : null
    if (!plain.words.length) throw new KultureError("no_effect", "En ese texto no hay nada que decir.", { path: "text", received: p.text })
    const fitted = voice ? matched(plain, voice.channels[0]) : null, talk = fitted ? fitted : p.duration !== undefined ? speechOf(p.text, { rate: plain.length / p.duration, lang: p.lang }) : plain, label = p.name !== undefined ? `dice ${p.name}` : undefined
    let part = label ?? "dice"
    if (label === undefined) for (let n = 2; phrases.some((x) => x.part === part); n++) part = `dice.${n}`
    const old = phrases.find((x) => x.part === part), others = phrases.filter((x) => x.part !== part), start = p.start ?? old?.start ?? Math.max(0, ...others.map((x) => x.end ?? 0)), end = start + talk.length
    const clash = others.find((x) => start < (x.end ?? Infinity) - 1e-6 && end > x.start + 1e-6)
    if (clash) tx.warnings.push(`Se pisa con «${clash.part}», que va del segundo ${r3(clash.start)} al ${r3(clash.end ?? clash.start)}: habla de las dos cosas a la vez.`)
    if (fitted && fitted.off > 0.3) tx.warnings.push(`La voz de "${p.voice}" casi no casa con ese texto: ¿dice otra cosa, o está en otro idioma (lang)?`)
    // ---- la cabeza baja un poco en lo que recalca, y las cejas suben al empezar y al preguntar
    const rests = restsOf(rig.rig), nods: { t: number; deg: number }[] = [], brows: { from: number; to: number; much: number }[] = []
    if (p.gestures) {
      let last = -1
      talk.beats.forEach((b, i) => { if (b.strong && b.t - last > 0.62) nods.push({ t: b.t, deg: 2 + 3 * chance(i + p.text.length) }), (last = b.t) })
      const strong = talk.beats.filter((b) => b.strong)
      if (strong.length) brows.push({ from: Math.max(0, strong[0].t - 0.16), to: strong[0].t + 0.3, much: 0.3 })
      // El tramo de cada pregunta o exclamación: sus dos últimas palabras
      let at = 0
      const text = p.text.toLowerCase()
      const ends = talk.words.map((w) => { const i = text.indexOf(w.text, at); if (i >= 0) at = i + w.text.length; return i < 0 ? "" : (/^[\s"'»)]*([?!])/.exec(text.slice(at))?.[1] ?? "") })
      ends.forEach((mark, i) => { if (mark) brows.push({ from: talk.words[Math.max(0, i - 1)].start, to: talk.words[i].end + 0.15, much: mark === "?" ? 0.6 : 0.45 }) })
    }
    const wave = (u: number): number => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2), nod = (t: number): number => nods.reduce((n, x) => n + x.deg * wave((t - x.t + 0.2) / 0.5), 0), lift = (t: number): number => Math.max(0, ...brows.map((b) => b.much * Math.min(1, Math.max(0, Math.min(t - b.from, b.to - t) / 0.14))))
    const beats = [{ t: 0, mouth: REST }, ...talk.beats.filter((b) => b.t > 1e-3 && b.t < talk.length - 1e-3), { t: talk.length, mouth: REST }]
    const mouthAt = (t: number): Record<string, number> => {
      const k = Math.max(1, beats.findIndex((b) => b.t >= t - 1e-9)), a = beats[k - 1], b = beats[k], u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1, A = mouthing(a.mouth), B = mouthing(b.mouth), s = u * u * (3 - 2 * u)
      return Object.fromEntries(Object.keys(A).map((n) => [n, round4(p.strength * (A[n] + (B[n] - A[n]) * s))]))
    }
    const times = [...new Set([...beats.map((b) => b.t), ...nods.flatMap((n) => [n.t - 0.2, n.t, n.t + 0.12, n.t + 0.3]), ...brows.flatMap((b) => [b.from, b.from + 0.14, b.to - 0.14, b.to])].map(round4))].filter((t) => t >= 0 && t <= talk.length).sort((a, b) => a - b).filter((t, i, l) => !i || t - l[i - 1] > 0.004)
    const keys = times.map((t): Key => { const deg = nod(t), up = lift(t); return { t, ease: "smooth", pose: parts.head && Math.abs(deg) > 1e-3 ? { [parts.head]: { q: spun(rests.get(parts.head)!, X, deg) } } : {}, morphs: worn(parts, { ...mouthAt(t), ...(brows.length ? { cejas: round4(up) } : {}) }) } })
    if (old) tx.update(rig.id, { motion: { ...rig.motion, plays: plays.filter((x) => x !== old) } })
    const clip = keepClip(tx, rig.id, part, { duration: talk.length, loop: false, keys, spare: true })
    addPlay(tx, rig.id, { clip, part, start, end, hold: false, adds: true, says: saying(p.text, talk.words, p.lang) })
    alive(tx, rig.id, parts)
    // La voz va con su frase: si se vuelve a decir sin ella, se calla
    const said = tx.scene.sounds.filter((s) => !(s.says === part && s.at === rig.id))
    if (voice || said.length < tx.scene.sounds.length) tx.setScene({ sounds: voice ? [...said, { id: `voz ${rig.id}${part === "dice" ? "" : ` ${part.replace(/^dice[ .]/, "")}`}`, file: { path: voice.path, seconds: voice.seconds }, times: [start], from: 0, loop: false, gain: 0, fade: 0, leave: 0, at: rig.id, says: part }] : said })
    tx.focus(rig.id)
    return { id: rig.id, name: part, start: r3(start), end: r3(end), words: talk.words.map((w) => ({ text: w.text, start: r3(start + w.start), end: r3(start + w.end) })), sceneLength: r3(timeLength(tx.state)) }
  },
})
