// Esqueletos y animación. Nadie escribe ángulos de huesos ni pinta pesos: se crea un esqueleto desde una plantilla
// ajustada al personaje (o con huesos dados en el mundo), se vincula la malla (los pesos los deduce el motor) y se
// posa con intenciones: «que el brazo apunte aquí», «gíralo 30° sobre el eje X del mundo», «que la mano llegue a
// este punto con el codo hacia allí». Las animaciones son poses clave en el tiempo.

import { type Vec3, type Mat4, m4, v3, rv, r3 } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { type Obj, descendants, neutralMesh, worldMatrix, evaluatedMesh, shownTriangles, worldBox } from "../core/doc.ts"
import { selectPoints } from "../mesh/points.ts"
import { stateAtTime } from "../core/time.ts"
import { Probe } from "../query/probe.ts"
import { lastWay, onto, soleAt } from "../rig/onto.ts"
import { KultureError, suggest } from "../core/errors.ts"
import {
  type Bone, type BonePose, type Pose, type Posed, type RigDef, type Quat, type Clip, type Ease, type Skin,
  evalPose, aim, rotateWorld, moveWorld, twist, qeuler, qmul, qconj, qfromAxes, sortBones, sampleMorphs, boneLength, tall,
} from "../rig/rig.ts"
import { computeSkin, cleanPose, isRestPose, onFrom, ownWeights, skinnedBy, skinLike } from "../rig/bind.ts"
import { bipedBones, quadrupedBones, chainBones, type BoneSpec } from "../rig/templates.ts"
import { readLater } from "../side/ahead.ts"
import { type Limit, type Limits, type Over, enforce, mirrorLimit, reachWithin, templateLimits } from "../rig/limits.ts"
import { playPose } from "../rig/play.ts"
import { type Move, reboned } from "../core/motion.ts"
import { allLinks } from "../core/modifiers.ts"
import { type Step, SLOW, canPin, drift, evenGround, feetOf, groundOf, measureSoles, lowest as footOver, nearGround, stances, steps, sunk, toGround } from "../rig/plant.ts"
import { reparent } from "../core/tree.ts"
import { withCurl } from "../rig/fingers.ts"
import { bodyOf } from "../rig/gait.ts"
import { Tasks } from "../rig/tasks.ts"
import { HAND, fingersFor, handHere, handWish, holdOf, missed } from "./grasp.ts"
import { lazily } from "../core/lazy.ts"

const later = lazily(import.meta.url), zones = later<typeof import("../rig/zones.ts")>("../rig/zones.ts"), masks = later<typeof import("../mesh/displace.ts")>("../mesh/displace.ts"), shapes = later<typeof import("./surface.ts")>("./surface.ts"), grammar = later<typeof import("../tex/grammar.ts")>("../tex/grammar.ts"), normals = later<typeof import("../mesh/edit.ts")>("../mesh/edit.ts")

type RigObj = Obj & { rig: RigDef }

// ------------------------------------------------------------------ ayudas

export function rigObject(tx: Tx, id: string): RigObj {
  const o = tx.obj(id)
  if (o.kind !== "rig" || !o.rig) {
    const rigs = [...tx.objects.values()].filter((x) => x.kind === "rig").map((x) => x.id)
    throw new KultureError("wrong_kind", `"${o.id}" es un objeto de tipo ${o.kind}, no un esqueleto.`, {
      hint: rigs.length ? `Esqueletos de la escena: ${rigs.join(", ")}.` : "No hay ningún esqueleto: créalo con rig.create.",
      example: { op: "rig.create", name: "esqueleto", template: "biped", fit: o.kind === "mesh" ? o.id : "cuerpo" },
    })
  }
  return o as RigObj
}

export function boneIndex(rig: RigDef, name: string, path: string): number {
  const i = rig.bones.findIndex((b) => b.name === name)
  if (i < 0) {
    const names = rig.bones.map((b) => b.name), here = rig.bones.find((b) => b.source === name)
    throw new KultureError("not_found", `El esqueleto no tiene ningún hueso "${name}".`, { path, hint: here ? `El que en su archivo se llamaba "${name}" se llama aquí "${here.name}".` : `Huesos: ${names.join(", ")}.${suggest(name, names)}` })
  }
  return i
}

/** Los huesos que se piden clavar, comprobados: hacen falta dos por encima que se doblen. */
function pinnable(rig: RigDef, names: unknown, path = "pin"): string[] {
  return [...new Set((names ?? []) as string[])].map((name, k) => {
    boneIndex(rig, name, `${path}[${k}]`)
    if (!canPin(rig, name)) throw new KultureError("bad_params", `«${name}» no se puede clavar: hacen falta dos huesos por encima que se doblen (muslo y pierna, brazo y antebrazo).`, { path: `${path}[${k}]`, example: { [path]: ["pie.l", "pie.r"] } })
    return name
  })
}

/** El marco del esqueleto en el mundo: para pasar puntos, direcciones y giros del mundo a sus coordenadas y al revés. */
function frameOf(tx: Tx, rigObj: Obj) {
  const W = worldMatrix(tx.state, rigObj), inv = m4.invert(W)
  const col = (k: number): Vec3 => v3.norm([W[k], W[k + 1], W[k + 2]])
  const q = qfromAxes(col(0), col(4), col(8))
  const scale = (Math.hypot(W[0], W[1], W[2]) + Math.hypot(W[4], W[5], W[6]) + Math.hypot(W[8], W[9], W[10])) / 3
  return {
    W,
    scale,
    point: (p: Vec3): Vec3 => m4.point(inv, p),
    dir: (d: Vec3): Vec3 => m4.dir(inv, d),
    world: (p: Vec3): Vec3 => m4.point(W, p),
    /** Un giro dado en ejes del mundo, en ejes del esqueleto. */
    rot: (d: Quat): Quat => qmul(qconj(q), qmul(d, q)),
  }
}

/** Dónde está cada hueso con la pose actual, en el mundo. */
function boneReport(tx: Tx, rigObj: RigObj, names?: string[], pose = rigObj.rig.pose) {
  const F = frameOf(tx, rigObj)
  const posed = evalPose(rigObj.rig.bones, pose)
  const list = names ?? rigObj.rig.bones.map((b) => b.name)
  return list.map((name) => {
    const i = posed.index.get(name)!
    const b = rigObj.rig.bones[i]
    return { name, ...(names ? {} : { parent: b.parent }), head: rv(F.world(posed.head[i])), tail: rv(F.world(posed.tail[i])) }
  })
}

const SIDE = /^(.*?)([._-])([lLrR])$/
/** El hueso del otro lado («brazo.l» ↔ «brazo.r»), o null si el nombre no lleva lado. */
export function otherSide(name: string): string | null {
  const m = SIDE.exec(name)
  if (!m) return null
  const o = { l: "r", r: "l", L: "R", R: "L" }[m[3]]!
  return `${m[1]}${m[2]}${o}`
}
const sideOf = (name: string): "l" | "r" | null => {
  const m = SIDE.exec(name)
  return m ? (m[3].toLowerCase() as "l" | "r") : null
}

/**
 * Refleja la pose de un hueso respecto al plano X del esqueleto. Los marcos de reposo de dos huesos simétricos son
 * reflejos el uno del otro salvo su eje X local, así que el giro local se refleja cambiando de signo y, z.
 */
function mirrorBonePose(p: BonePose | undefined): BonePose | undefined {
  if (!p) return undefined
  return {
    ...(p.q ? { q: [p.q[0], -p.q[1], -p.q[2], p.q[3]] as Quat } : {}),
    ...(p.t ? { t: [-p.t[0], p.t[1], p.t[2]] as Vec3 } : {}),
    ...(p.s !== undefined ? { s: p.s } : {}),
  }
}

/** La pose al revés: lo que hace el lado izquierdo lo hace el derecho y viceversa (la otra mitad de un paso). */
export function flipPose(bones: readonly Bone[], pose: Pose): Pose {
  const names = new Set(bones.map((b) => b.name))
  const out: { [b: string]: BonePose } = {}
  for (const b of bones) {
    const o = otherSide(b.name)
    const src = o && names.has(o) ? o : b.name
    const m = mirrorBonePose(pose[src])
    if (m) out[b.name] = m
  }
  return cleanPose(out)
}

function chainOf(bones: readonly Bone[], name: string, n: number): string[] {
  const byName = new Map(bones.map((b) => [b.name, b]))
  const out: string[] = []
  let cur: string | null = name
  while (cur !== null && out.length < n) {
    out.push(cur)
    cur = byName.get(cur)?.parent ?? null
  }
  return out
}

function ancestorsOf(bones: readonly Bone[], name: string): Set<string> {
  const byName = new Map(bones.map((b) => [b.name, b]))
  const out = new Set<string>()
  let cur = byName.get(name)?.parent ?? null
  while (cur !== null && !out.has(cur)) {
    out.add(cur)
    cur = byName.get(cur)?.parent ?? null
  }
  return out
}

// ------------------------------------------------------------------ crear y editar huesos

const BONE_IN = S.obj(
  {
    name: S.str("Nombre del hueso (único). Con «.l» / «.r» al final, los reflejos y volteos saben cuál es su pareja."),
    head: S.vec3("Cabeza, en el mundo: donde gira (hombro, codo, rodilla…)."),
    tail: S.vec3("Punta, en el mundo: hacia donde apunta."),
    parent: S.str("Hueso padre (sin él, es una raíz).", { optional: true }),
    rigid: S.bool("Lo que lleva no se dobla: un cráneo, un casco. Al deducir los pesos, la cara no se tuerce con el cuello. La cabeza de las plantillas ya lo es.", { optional: true }),
    apart: S.bool("Hueso suelto: no tira de lo que se vincula solo, solo de lo que se le diga con `only` o `bone`. Para coletas, capas, borlas y faldones, que cuelgan pero no son el cuerpo.", { optional: true }),
  },
  "Un hueso.",
)

const stiff = (b: { rigid?: boolean; apart?: boolean }): { rigid?: true; apart?: true } => ({ ...(b.rigid ? { rigid: true } : {}), ...(b.apart ? { apart: true } : {}) })

function checkBones(specs: BoneSpec[], path: string): BoneSpec[] {
  const seen = new Set<string>()
  for (const b of specs) {
    if (seen.has(b.name)) throw new KultureError("bad_params", `Hay dos huesos llamados "${b.name}".`, { path, hint: "Cada hueso necesita un nombre único." })
    seen.add(b.name)
    if (v3.dist(b.head, b.tail) < 1e-4) throw new KultureError("bad_params", `El hueso "${b.name}" no tiene longitud: su cabeza y su punta coinciden.`, { path, hint: "head es donde gira y tail hacia donde apunta; deben estar separados." })
  }
  try {
    return sortBones(specs as Bone[]) as BoneSpec[]
  } catch (e) {
    const [kind, a, b] = String((e as Error).message).split(":")
    if (kind === "ciclo") throw new KultureError("bad_params", `Los padres de los huesos forman un ciclo (pasa por "${a}").`, { path })
    if (kind === "padre") throw new KultureError("bad_params", `El hueso "${a}" tiene como padre "${b}", que no existe.`, { path, hint: `Huesos: ${[...seen].join(", ")}.${suggest(b, [...seen])}` })
    throw e
  }
}

/** Puntos de una malla en el mundo (tal como se ve). */
function worldPoints(tx: Tx, o: Obj): number[] {
  const m = evaluatedMesh(o), W = worldMatrix(tx.state, o), P = m.P
  const out = new Array<number>(P.length)
  for (let i = 0; i < P.length; i += 3) {
    const p = m4.point(W, [P[i], P[i + 1], P[i + 2]])
    out[i] = p[0]
    out[i + 1] = p[1]
    out[i + 2] = p[2]
  }
  return out
}

/** Vincula una malla a un esqueleto (la emparenta con él) y resume qué hueso mueve cuánto. */
/** Los huesos que sobran si solo tiran unos y lo que cuelga de ellos. Van uno a uno: el padre de uno que tira no lo arrastra. */
function leftOut(rig: RigDef, only: readonly string[]): string[] {
  const keep = new Set(only)
  for (const b of rig.bones) if (b.parent !== null && keep.has(b.parent)) keep.add(b.name)
  return rig.bones.map((b) => `${keep.has(b.name) ? "+" : "="}${b.name}`)
}

function bindMesh(tx: Tx, meshId: string, rigObj: RigObj, mode: "auto" | "rigid", bone?: string, parent = true, smooth?: number, without?: readonly string[], picked = false, full = true) {
  const m = tx.meshObj(meshId)
  if (bone !== undefined) boneIndex(rigObj.rig, bone, "bone")
  if (parent && m.parent !== rigObj.id) reparent(tx, m.id, rigObj.id)
  // Con los huesos ya elegidos no hay nada de qué avisar: en un guion, los pesos y su recuento esperan a que alguien los mire
  const waits = picked && mode === "auto" && !!tx.ahead, skin = computeSkin(tx.state, tx.obj(m.id), tx.obj(rigObj.id), mode, bone, smooth, without, waits, full)
  const n = tx.update(m.id, { skin }), about = { id: n.id, mode, verts: skin.n, ...(skin.bone ? { bone: skin.bone } : {}) }, { bones } = rigObj.rig
  if (waits) return { ...about, get influence() { return principal(skin, bones).influence } }
  const { counts, influence } = principal(skin, bones)
  const idle = mode === "auto" && !picked ? rigObj.rig.bones.filter((_, i) => !counts.has(i)).map((b) => b.name) : []
  if (idle.length) tx.warnings.push(`En «${n.id}», ${idle.length === 1 ? "el hueso" : "los huesos"} ${idle.join(", ")} no ${idle.length === 1 ? "es el principal de ningún vértice" : "son los principales de ningún vértice"}: ${idle.length === 1 ? "está" : "están"} lejos de la malla o tapados por otros.`)
  return { ...about, influence }
}
/** De cada hueso, de cuántos vértices es el que más tira. */
function principal(skin: Skin, bones: readonly Bone[]): { counts: Map<number, number>; influence: Record<string, number> } {
  const counts = new Map<number, number>(), influence: Record<string, number> = {}, { idx, w } = skin
  for (let v = 0; v < skin.n; v++) if (w[v * 4] > 0) counts.set(idx[v * 4], (counts.get(idx[v * 4]) ?? 0) + 1)
  for (const [bi, c] of [...counts].sort((a, b) => b[1] - a[1])) influence[bones[bi].name] = c
  return { counts, influence }
}

defineOp({
  name: "rig.create",
  label: "Crear esqueleto",
  summary:
    "Crea un esqueleto. Con `template` (biped, quadruped, chain) y `fit`, los huesos se ajustan solos a la malla (alturas por proporciones; piernas, brazos, cabeza y pies por sus vértices). O da `bones` con cabeza y punta en el mundo. `bind` vincula mallas en el mismo paso. Devuelve dónde quedó cada hueso.",
  params: {
    name: S.str("Nombre del esqueleto.", { default: "esqueleto" }),
    template: S.enum(["biped", "quadruped", "chain"], "Plantilla: bípedo de pie mirando a −Y, cuadrúpedo mirando a −Y, o cadena (cola, tentáculo, cuerda).", { optional: true }),
    fit: S.ref("Malla a la que se ajusta la plantilla.", { optional: true }),
    bones: S.arr(BONE_IN, "Huesos dados a mano, con head y tail en el mundo (en vez de plantilla).", { optional: true }),
    arms: S.enum(["auto", "t", "down"], "Bípedo: brazos abiertos (en T o en A) o caídos. auto lo mira en la malla.", { default: "auto" }),
    count: S.int("Cadena: nº de huesos.", { default: 4, min: 1, max: 64 }),
    prefix: S.str("Cadena: nombre base de los huesos (cola → cola.1, cola.2…).", { default: "hueso" }),
    from: S.vec3("Cadena sin malla: punto de salida en el mundo.", { optional: true }),
    to: S.vec3("Cadena sin malla: punto final en el mundo.", { optional: true }),
    start: S.enum(["left", "right", "front", "back", "bottom", "top"], "Cadena ajustada a una malla: lado por el que empieza (por defecto, el extremo menor de su eje más largo).", { optional: true }),
    at: S.vec3("Origen del esqueleto en el mundo (por defecto, abajo en el centro de sus huesos).", { optional: true }),
    bind: S.refs("Mallas que se vinculan ya (pesos automáticos).", { optional: true }),
    limits: S.bool("Bípedo y cuadrúpedo: los codos y las rodillas solo se doblan hacia su lado, y cuello, hombros y caderas giran lo que giran de verdad (se cambian con rig.limits).", { default: true }),
  },
  examples: [
    { name: "esqueleto", template: "biped", fit: "cuerpo", bind: ["cuerpo"] },
    { name: "cola", template: "chain", fit: "cola", count: 5, prefix: "cola", start: "front" },
    { name: "brazo", bones: [{ name: "hombro", head: [0, 0, 1], tail: [0.3, 0, 1] }, { name: "codo", parent: "hombro", head: [0.3, 0, 1], tail: [0.6, 0, 1] }] },
  ],
  run(tx, p) {
    let specs: BoneSpec[]
    let info: Record<string, unknown> = {}
    if (p.bones) {
      specs = (p.bones as { name: string; head: Vec3; tail: Vec3; parent?: string; rigid?: boolean }[]).map((b) => ({ name: b.name, parent: b.parent ?? null, head: b.head, tail: b.tail, ...stiff(b) }))
    } else if (p.template) {
      if (p.template === "chain" && p.from && p.to) ({ bones: specs, info } = chainBones(p.prefix, p.count, { from: p.from, to: p.to }))
      else {
        if (!p.fit)
          throw new KultureError("bad_params", `La plantilla "${p.template}" necesita \`fit\`: la malla a la que se ajusta${p.template === "chain" ? " (o from y to)" : ""}.`, {
            path: "fit",
            example: p.template === "chain" ? { op: "rig.create", template: "chain", from: [0, 0.2, 0.5], to: [0, 0.8, 0.3], count: 5, prefix: "cola" } : { op: "rig.create", template: p.template, fit: "cuerpo" },
          })
        const o = tx.meshObj(p.fit)
        const P = worldPoints(tx, o), box = worldBox(tx.state, o)
        if (p.template === "biped") ({ bones: specs, info } = bipedBones(P, box, p.arms))
        else if (p.template === "quadruped") ({ bones: specs, info } = quadrupedBones(P, box))
        else ({ bones: specs, info } = chainBones(p.prefix, p.count, { P, box, start: p.start }))
      }
    } else {
      throw new KultureError("bad_params", "Indica `template` (con `fit`) o `bones`.", {
        hint: "Plantillas: biped, quadruped, chain. Los huesos a mano van con head y tail en el mundo.",
        example: { op: "rig.create", name: "esqueleto", template: "biped", fit: "cuerpo" },
      })
    }
    specs = checkBones(specs, p.bones ? "bones" : "template")
    // Origen: el pedido, o abajo en el centro de los huesos
    let origin: Vec3 = p.at
    if (!origin) {
      const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
      for (const b of specs) for (const q of [b.head, b.tail]) for (const a of [0, 1, 2]) {
        lo[a] = Math.min(lo[a], q[a])
        hi[a] = Math.max(hi[a], q[a])
      }
      origin = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]
    }
    const bones: Bone[] = specs.map((b) => ({ name: b.name, parent: b.parent, head: v3.sub(b.head, origin), tail: v3.sub(b.tail, origin), ...stiff(b) }))
    const o = tx.add({ name: p.name, kind: "rig", rig: { bones, pose: {}, poses: {}, clips: {}, ...(p.limits && !p.bones && p.template !== "chain" ? { limits: templateLimits(p.template, bones) } : {}) }, t: origin }) as RigObj
    const bound = ((p.bind ?? []) as string[]).map((id) => bindMesh(tx, id, rigObject(tx, o.id), "auto"))
    tx.focus(origin)
    return { id: o.id, ...info, bones: boneReport(tx, rigObject(tx, o.id)), ...(bound.length ? { bound } : {}) }
  },
})

defineOp({
  name: "rig.edit",
  label: "Editar huesos",
  summary:
    "Cambia los huesos de un esqueleto: `add` (cabeza y punta en el mundo), `set` (mover, renombrar o cambiar el padre de uno), `remove` (sus hijos pasan a su padre) y `symmetrize` (copia los de un lado al otro, «.l» → «.r»). Las mallas vinculadas se vuelven a vincular solas; las poses y animaciones siguen los nombres nuevos.",
  params: {
    target: S.ref("Esqueleto."),
    add: S.arr(BONE_IN, "Huesos nuevos.", { optional: true }),
    set: S.arr(
      S.obj(
        {
          bone: S.str("Hueso que se cambia."),
          name: S.str("Nombre nuevo.", { optional: true }),
          head: S.vec3("Cabeza nueva, en el mundo (en reposo).", { optional: true }),
          tail: S.vec3("Punta nueva, en el mundo (en reposo).", { optional: true }),
          parent: S.any("Padre nuevo (null = raíz).", { optional: true }),
          rigid: S.bool("Si lo que lleva no se dobla (un cráneo).", { optional: true }),
          apart: S.bool("Si solo tira de lo que se le diga (rig.bind { only }): coletas, capas, borlas.", { optional: true }),
        },
        "Cambio de un hueso.",
      ),
      "Huesos que se cambian.",
      { optional: true },
    ),
    remove: S.arr(S.str("Hueso."), "Huesos que se quitan.", { optional: true }),
    symmetrize: S.enum(["l", "r"], "Copia los huesos de ese lado al otro, reflejados en el plano X del esqueleto (crea o recoloca la pareja).", { optional: true }),
  },
  examples: [
    { target: "esqueleto", set: [{ bone: "mano.l", tail: [0.78, 0, 1.3] }], symmetrize: "l" },
    { target: "esqueleto", add: [{ name: "coleta", parent: "cabeza", head: [0, 0.08, 1.7], tail: [0, 0.18, 1.45] }] },
  ],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    const F = frameOf(tx, rigObj)
    let bones: Bone[] = rig.bones.map((b) => ({ ...b }))
    const renames = new Map<string, string>()
    const removed = new Set<string>()
    const find = (name: string, path: string) => {
      const b = bones.find((x) => x.name === name)
      if (!b) {
        const names = bones.map((x) => x.name)
        throw new KultureError("not_found", `El esqueleto no tiene ningún hueso "${name}".`, { path, hint: `Huesos: ${names.join(", ")}.${suggest(name, names)}` })
      }
      return b
    }
    for (const [k, s] of ((p.set ?? []) as { bone: string; name?: string; head?: Vec3; tail?: Vec3; parent?: string | null; rigid?: boolean; apart?: boolean }[]).entries()) {
      const b = find(s.bone, `set[${k}].bone`)
      const i = bones.indexOf(b)
      let nb: Bone = { ...b, ...(s.head ? { head: F.point(s.head) } : {}), ...(s.tail ? { tail: F.point(s.tail) } : {}), ...(s.rigid === undefined ? {} : { rigid: s.rigid || undefined }), ...(s.apart === undefined ? {} : { apart: s.apart || undefined }) }
      if (s.parent !== undefined) {
        if (s.parent !== null && typeof s.parent !== "string") throw new KultureError("bad_params", "`parent` es el nombre de un hueso o null.", { path: `set[${k}].parent` })
        if (s.parent !== null) find(s.parent, `set[${k}].parent`)
        nb = { ...nb, parent: s.parent }
      }
      if (s.name && s.name !== b.name) {
        if (bones.some((x) => x.name === s.name)) throw new KultureError("bad_params", `Ya hay un hueso "${s.name}".`, { path: `set[${k}].name` })
        renames.set(b.name, s.name)
        bones = bones.map((x) => (x.parent === b.name ? { ...x, parent: s.name! } : x))
        // Con el nombre nuevo se exporta: el que traía de otro programa ya no cuenta
        const { source: _was, ...own } = nb
        nb = { ...own, name: s.name }
      }
      bones[i] = nb
    }
    for (const [k, name] of ((p.remove ?? []) as string[]).entries()) {
      const b = find(name, `remove[${k}]`)
      bones = bones.filter((x) => x !== b).map((x) => (x.parent === b.name ? { ...x, parent: b.parent } : x))
      removed.add(b.name)
    }
    for (const b of (p.add ?? []) as { name: string; head: Vec3; tail: Vec3; parent?: string; rigid?: boolean }[]) {
      if (bones.some((x) => x.name === b.name)) throw new KultureError("bad_params", `Ya hay un hueso "${b.name}".`, { path: "add", hint: "Para moverlo, usa set." })
      bones.push({ name: b.name, parent: b.parent ?? null, head: F.point(b.head), tail: F.point(b.tail), ...stiff(b) })
    }
    let mirrored = 0
    if (p.symmetrize) {
      for (const b of [...bones]) {
        if (sideOf(b.name) !== p.symmetrize) continue
        const o = otherSide(b.name)!
        const parent = b.parent === null ? null : (otherSide(b.parent) && sideOf(b.parent) === p.symmetrize ? otherSide(b.parent)! : b.parent)
        const twin: Bone = { name: o, parent, head: [-b.head[0], b.head[1], b.head[2]], tail: [-b.tail[0], b.tail[1], b.tail[2]], ...stiff(b) }
        const at = bones.findIndex((x) => x.name === o)
        if (at >= 0) bones[at] = twin
        else bones.push(twin)
        mirrored++
      }
      if (!mirrored) tx.warnings.push(`No hay huesos que acaben en «.${p.symmetrize}»: symmetrize no ha hecho nada.`)
    }
    bones = checkBones(bones as BoneSpec[], "set") as Bone[]
    const keep = (pose: Pose): Pose => {
      const out: { [b: string]: BonePose } = {}
      for (const [k, v] of Object.entries(pose)) if (!removed.has(k)) out[renames.get(k) ?? k] = v
      return out
    }
    const poses: Record<string, Pose> = {}
    for (const [k, v] of Object.entries(rig.poses)) poses[k] = keep(v)
    const clips: Record<string, Clip> = {}
    for (const [k, c] of Object.entries(rig.clips)) clips[k] = { ...c, keys: c.keys.map(({ pins, ...key }) => {
      const held = pins?.filter((b) => !removed.has(b)).map((b) => renames.get(b) ?? b)
      return { ...key, pose: keep(key.pose), ...(held?.length ? { pins: held } : {}) }
    }) }
    const soles = rig.soles && Object.fromEntries(Object.entries(rig.soles).filter(([b]) => !removed.has(b)).map(([b, l]) => [renames.get(b) ?? b, l]))
    const limits: { [b: string]: Limit } = {}
    for (const [k, v] of Object.entries(rig.limits ?? {})) if (!removed.has(k)) limits[renames.get(k) ?? k] = v
    if (p.symmetrize) for (const [k, v] of Object.entries(limits)) if (sideOf(k) === p.symmetrize) limits[otherSide(k)!] = mirrorLimit(v)
    tx.update(rigObj.id, { rig: { ...rig, bones, pose: keep(rig.pose), poses, clips, ...(rig.limits ? { limits } : {}), ...(soles ? { soles } : {}) } })
    // Un vínculo rígido sigue a su hueso aunque cambie de nombre
    // Las formas clave que mueve un hueso, con él: si se llama de otra manera o si ya no está
    for (const m of skinnedBy(tx.state, rigObj.id)) {
      if (!m.morphs || !Object.values(m.morphs.keys).some((k) => k.drive && (renames.has(k.drive.bone) || removed.has(k.drive.bone)))) continue
      const keys = Object.fromEntries(Object.entries(m.morphs.keys).map(([k, { drive, ...free }]) => {
        if (drive && removed.has(drive.bone)) tx.warnings.push(`«${k}» de "${m.id}" la movía «${drive.bone}», que ya no está: queda suelta.`)
        return [k, drive && !removed.has(drive.bone) ? { ...free, drive: { ...drive, bone: renames.get(drive.bone) ?? drive.bone } } : free]
      }))
      tx.update(m.id, { morphs: { ...m.morphs, keys } })
    }
    // Y lo que se mueve: manos que van a sitios, cosas que van en una mano, animaciones de un solo brazo
    if (renames.size || removed.size) for (const o of [...tx.objects.values()]) {
      if (!o.motion) continue
      const { motion, lost } = reboned(o.motion, rigObj.id, o.id === rigObj.id, (b) => (removed.has(b) ? null : (renames.get(b) ?? b)))
      tx.update(o.id, { motion })
      if (lost.length) tx.warnings.push(`"${o.id}" pierde ${lost.map((n) => `«${n}»`).join(", ")}: ${lost.length > 1 ? "dependían" : "dependía"} de un hueso que ya no está.`)
    }
    for (const m of skinnedBy(tx.state, rigObj.id)) if (m.skin?.bone && renames.has(m.skin.bone)) tx.update(m.id, { skin: { ...m.skin, bone: renames.get(m.skin.bone) } })
    tx.focus(rigObj.id)
    return { id: rigObj.id, bones: boneReport(tx, rigObject(tx, rigObj.id)), ...(mirrored ? { mirrored } : {}), ...(removed.size ? { removed: [...removed] } : {}) }
  },
})

// ------------------------------------------------------------------ vincular

defineOp({
  name: "rig.bind",
  label: "Vincular al esqueleto",
  summary:
    "Vincula mallas a un esqueleto para que sigan sus poses. `auto` deduce los pesos de la forma (cercanía a los huesos, sin atravesar la malla, suavizado); `rigid` ata toda la malla a un hueso (una espada a la mano, un casco a la cabeza). La malla pasa a ser hija del esqueleto (moverlo la mueve; borrarlo con object.delete la borra con él: para quitar solo el esqueleto, rig.unbind antes). Si después cambia su geometría o los huesos, se vuelve a vincular sola.",
  params: {
    target: S.refs("Mallas."),
    rig: S.ref("Esqueleto."),
    mode: S.enum(["auto", "rigid"], "auto: pesos deducidos; rigid: todo a un hueso. Diciendo `bone`, rigid.", { optional: true }),
    bone: S.str("El hueso al que va atada entera. Con rigid y sin decirlo, el más cercano al centro de la malla.", { optional: true }),
    parent: S.bool("Emparentar la malla con el esqueleto (para que lo siga al moverlo).", { default: true }),
    without: S.words("auto: huesos que no tiran de esta malla, ni lo que cuelga de ellos: { target: 'cabeza', without: ['coleta'] }, para que el cráneo no siga a la coleta. Con `like`, lo que llevaran esos huesos pasa al que los sujeta: { target: 'chaleco', like: 'cuerpo', without: ['brazo.l', 'brazo.r'] }, y la prenda no se va detrás del brazo.", { optional: true }),
    only: S.words("auto: solo tiran estos huesos y lo que cuelga de ellos: { target: 'capa', only: ['capa'] }.", { optional: true }),
    like: S.ref("Otra malla ya vinculada de la que copia los pesos, punto por punto: la ropa ceñida sigue a la piel de debajo sin atravesarla. Con mode: 'rigid' va toda de una pieza con el punto que tenga más cerca: un broche, una hebilla, un botón.", { optional: true }),
    volume: S.bool("auto: codos, rodillas y muñecas se doblan y giran sin hundirse. false: la mezcla sencilla de huesos, igual que la hará un juego con el GLB.", { default: true }),
    smooth: S.int("auto: pasadas de suavizado de los pesos sobre la malla (más = articulaciones más blandas).", { default: 2, min: 0, max: 20 }),
  },
  examples: [{ target: "cuerpo", rig: "esqueleto" }, { target: "espada", rig: "esqueleto", bone: "mano.r" }, { target: "cara", rig: "esqueleto", without: ["coleta"] }, { target: ["camisa", "chaleco"], rig: "esqueleto", like: "cuerpo" }, { target: "broche", rig: "esqueleto", like: "cuerpo", mode: "rigid" }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.rig), mode = p.mode ?? (p.bone ? "rigid" : "auto")
    if (p.bone && mode === "auto") throw new KultureError("bad_params", "Con `mode: \"auto\"` los pesos salen de todos los huesos: no se elige uno.", { path: "bone", hint: "Quita `mode` para atarla entera a ese hueso, o quita `bone`." })
    for (const b of (p.without ?? []) as string[]) boneIndex(rigObj.rig, b, "without")
    if (p.without?.length && mode === "rigid" && !p.like) throw new KultureError("bad_params", "`without` es de los pesos automáticos: con `rigid` ya manda un solo hueso.", { path: "without" })
    if (!isRestPose(rigObj.rig.pose)) tx.warnings.push(`«${rigObj.id}» está posado: los pesos se calculan contra su reposo, así que la malla debe estar modelada en la postura de reposo. Ahora ya sigue la pose.`)
    if (p.like && (p.bone || p.only?.length)) throw new KultureError("bad_params", "Con `like` los pesos son los de esa malla: no se eligen huesos.", { path: "like", hint: "Quita `bone` y `only`. Con `without`, lo que lleven esos huesos pasa al que los sujeta." })
    if (p.like) {
      const src = tx.meshObj(p.like)
      if (src.skin?.rig !== rigObj.id) throw new KultureError("bad_params", `"${src.id}" no está vinculada a "${rigObj.id}".`, { path: "like", hint: "Primero vincula esa malla con mode: 'auto' y después copia de ella." })
      const out = (p.target as string[]).map((id) => {
        const m = tx.meshObj(id)
        if (m.id === src.id) throw new KultureError("bad_params", "Una malla no puede copiar los pesos de sí misma.", { path: "like" })
        if (p.parent && m.parent !== rigObj.id) reparent(tx, m.id, rigObj.id)
        const skin = skinLike(tx.state, tx.obj(m.id), tx.obj(rigObj.id), src, mode === "rigid", p.without)
        tx.update(m.id, { skin })
        return { id: m.id, mode: "own", verts: skin.n, like: src.id }
      })
      tx.focus(out[0].id)
      leftBehind(tx, rigObj.id, out.map((o) => o.id))
      return { rig: rigObj.id, bound: out }
    }
    for (const b of (p.only ?? []) as string[]) boneIndex(rigObj.rig, b, "only")
    if (p.only?.length && (mode === "rigid" || p.without?.length)) throw new KultureError("bad_params", "`only` es de los pesos automáticos y no va con `without`.", { path: "only" })
    const without = p.only?.length ? leftOut(rigObj.rig, p.only) : p.without
    const out = (p.target as string[]).map((id) => bindMesh(tx, id, rigObject(tx, rigObj.id), mode, p.bone, p.parent, p.smooth, without, !!p.only?.length, p.volume))
    tx.focus(out[0].id)
    leftBehind(tx, rigObj.id, out.map((o) => o.id))
    return readLater({ rig: rigObj.id, bound: out })
  },
})

/** Lo que cuelga de una malla vinculada (las uñas de una mano, los botones de una chaqueta) no la sigue cuando se dobla: se queda donde estaba en reposo. */
function leftBehind(tx: Tx, rig: string, bound: readonly string[]): void {
  const set = new Set(bound), tools = new Set([...tx.objects.values()].flatMap((o) => allLinks(o.modifiers ?? []).map((l) => l.id))), loose = [...tx.objects.values()].filter((o) => { if (o.kind !== "mesh" || o.skin || set.has(o.id) || tools.has(o.id)) return false; for (let up = o.parent; up; up = tx.objects.get(up)?.parent ?? null) if (set.has(up)) return true; return false }).map((o) => o.id)
  if (!loose.length) return
  const few = loose.slice(0, 8).map((id) => `"${id}"`).join(", ")
  tx.warnings.push(`${few}${loose.length > 8 ? ` y ${loose.length - 8} más` : ""} ${loose.length > 1 ? "cuelgan" : "cuelga"} de lo que acabas de vincular y no ${loose.length > 1 ? "lo siguen" : "lo sigue"} al posar. Vincúlalo también: rig.bind { target: […], rig: "${rig}" }, con \`bone\` si va pegado a un solo hueso o \`like\` si va sobre la piel.`)
}

defineOp({
  name: "rig.weights",
  label: "Repartir pesos",
  summary:
    "Dice a mano qué hueso manda en una zona de una malla ya vinculada, cuando la forma no basta: una mandíbula en una cara de una pieza, unos dientes, una tela que no debe seguir a la pierna de al lado. La zona son unos puntos (`points`, con `soft` metros para perderse alrededor, andando por la superficie: no salta de un labio al otro), un dibujo de 0 a 1 (`mask`, como las de los materiales) o los dos; sin ninguno, toda la malla. En ella manda `bone` (del todo, o en parte con `amount`; 0 se lo quita), o una fila de huesos seguidos (`row`: brazo, antebrazo, mano), que cambia de uno a otro en cada articulación a lo largo de `blend` metros. `pieces: true` hace que cada pieza suelta (un diente, un botón) vaya entera, sin doblarse. Varias llamadas se suman, en orden.",
  params: {
    target: S.ref("Malla ya vinculada (rig.bind)."),
    bone: S.str("El hueso que manda en la zona.", { optional: true }),
    row: S.words("Huesos seguidos, del que sujeta al de la punta.", { optional: true }),
    blend: S.num("row: metros que dura el paso de un hueso al siguiente, a caballo de la articulación.", { optional: true, min: 0 }),
    points: S.points("La zona, en el espacio de la malla sin posar.", { optional: true }),
    soft: S.num("Metros alrededor de `points` en los que se va perdiendo.", { default: 0, min: 0 }),
    mask: S.any("La zona como un dibujo de 0 a 1 (help { topic: 'masks' }). Con `points`, donde coincidan los dos.", { optional: true }),
    amount: S.num("Cuánto manda, de 0 a 1. Con `bone`, 0 se lo quita.", { default: 1, min: 0, max: 1 }),
    pieces: S.bool("Cada pieza suelta que toque la zona, entera con unos mismos pesos.", { default: false }),
  },
  examples: [{ target: "cara", bone: "mandibula", points: { where: "z < 1.62 && y < -0.05" }, soft: 0.03 }, { target: "manga", row: ["brazo.l", "antebrazo.l"], blend: 0.08 }, { target: "falda", bone: "muslo.r", amount: 0 }, { target: "dientes", pieces: true }],
  run(tx, p, given) {
    const o = tx.meshObj(p.target)
    if (!o.skin) throw new KultureError("bad_params", `"${o.id}" no está vinculada a ningún esqueleto.`, { path: "target", hint: "Primero rig.bind; esto corrige lo que salga.", example: { op: "rig.bind", target: o.id, rig: [...tx.objects.values()].find((x) => x.kind === "rig")?.id ?? "esqueleto" } })
    const rigObj = rigObject(tx, o.skin.rig), { bones } = rigObj.rig, row = p.row as string[] | undefined
    if (p.bone && row) throw new KultureError("bad_params", "`bone` y `row` son dos maneras de decir quién manda: una de las dos.", { path: "row" })
    if (!p.bone && !row && !p.pieces) throw new KultureError("bad_params", "Falta decir quién manda: `bone`, `row` o `pieces: true`.", { path: "bone" })
    if (row && row.length < 2) throw new KultureError("bad_params", "`row` son dos huesos seguidos o más. Para uno solo, `bone`.", { path: "row" })
    for (const [k, needs] of [["blend", !!row], ["amount", !!p.bone || !!row], ["soft", p.points !== undefined]] as const) if (given.has(k) && !needs) throw new KultureError("bad_params", k === "soft" ? "`soft` es lo que se pierden los `points`: sin ellos no hay de dónde." : `\`${k}\` va con \`${k === "blend" ? "row" : "bone"}\`.`, { path: k })
    if (row && p.amount === 0) throw new KultureError("bad_params", "`amount: 0` le quita la zona a un hueso: va con `bone`.", { path: "amount" })
    const m = neutralMesh(o), kit = zones(), chosen = p.points === undefined ? null : selectPoints(m, p.points)
    if (chosen && !chosen.size) throw new KultureError("no_effect", `En "${o.id}" no hay ningún punto así.`, { path: "points", hint: "`ask { what: \"select\" }` enseña qué se elige. Son coordenadas de la malla, sin posar." })
    const share = chosen ? kit.fading(m, chosen, p.soft) : new Float32Array(m.nv).fill(1)
    if (p.mask !== undefined) { const w = masks().maskAtVertices(shapes().shapeOf(tx.state, o, m), grammar().normalizeMask(p.mask, "mask"), normals().vertexNormals(m)); tx.warnings.push(...w.warnings); for (let v = 0; v < m.nv; v++) share[v] *= Math.max(0, Math.min(1, w.values[v])) }
    const moved = share.reduce((n, x) => n + (x > 0 ? 1 : 0), 0)
    if (!moved) throw new KultureError("no_effect", `En esa zona no queda ningún punto de "${o.id}".`, { path: "mask" })
    let now: { idx: Uint16Array; w: Float32Array } = { idx: o.skin.idx, w: o.skin.w }
    if (p.bone) {
      const b = boneIndex(rigObj.rig, p.bone, "bone")
      if (p.amount === 0) now = kit.takeAway(now, share, b, bones[b].parent === null ? b : boneIndex(rigObj.rig, bones[b].parent!, "bone"))
      else { const to = [[b, 1]] as const; now = kit.handOver(now, share.map((x) => x * p.amount), () => to) }
    } else if (row) {
      const at = row.map((b, i) => boneIndex(rigObj.rig, b, `row[${i}]`))
      at.forEach((b, i) => { if (i && bones[b].parent !== bones[at[i - 1]].name) tx.warnings.push(`"${row[i]}" no cuelga de "${row[i - 1]}": la fila se reparte igual, pero esa articulación no es una de verdad.`) })
      const short = Math.min(...at.map((b) => v3.dist(bones[b].head, bones[b].tail))), blend = p.blend ?? 0.5 * short, share_ = kit.alongRow(bones, at, blend), B = o.skin.bind as Mat4
      now = kit.handOver(now, share.map((x) => x * p.amount), (v) => share_(m4.point(B, m.vert(v))))
    }
    let whole = 0
    if (p.pieces) { const r = kit.wholePieces(m, now, share); now = r.weights; whole = r.pieces }
    tx.update(o.id, { skin: ownWeights(o, rigObj, now, o.skin.bind as Mat4, o.skin) })
    tx.focus(o.id)
    // De quién es ahora la malla, de más a menos
    const sum = new Float64Array(bones.length)
    for (let k = 0; k < now.w.length; k++) sum[now.idx[k]] += now.w[k] / m.nv
    return { id: o.id, rig: rigObj.id, points: moved, ...(p.pieces ? { pieces: whole } : {}), bones: Object.fromEntries([...sum].map((x, i) => [bones[i].name, Math.round(x * 1000) / 10] as const).filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, 8)) }
  },
})

defineOp({
  name: "rig.unbind",
  label: "Desvincular del esqueleto",
  summary: "Suelta mallas de su esqueleto. Por defecto vuelven a su forma de reposo; con `apply: true` se quedan con la forma de la pose actual (se hornea en la malla, con sus modificadores).",
  params: {
    target: S.refs("Mallas vinculadas."),
    apply: S.bool("Conservar la forma posada.", { default: false }),
  },
  examples: [{ target: "cuerpo" }, { target: "estatua", apply: true }],
  run(tx, p) {
    const out = []
    for (const id of p.target as string[]) {
      const o = tx.meshObj(id)
      if (!o.skin) {
        tx.warnings.push(`«${o.id}» no estaba vinculada a ningún esqueleto.`)
        continue
      }
      if (p.apply) tx.update(o.id, { mesh: evaluatedMesh(o), modifiers: [], clay: undefined, skin: undefined })
      else tx.update(o.id, { skin: undefined })
      out.push(o.id)
    }
    if (out.length) tx.focus(out[0])
    return { unbound: out, applied: !!p.apply }
  },
})

// ------------------------------------------------------------------ posar

const BONE_POSE = {
  reset: S.bool("Vuelve el hueso a su reposo antes de lo demás.", { optional: true }),
  aim: S.vec3("Dirección del MUNDO hacia la que apunta el hueso (de su cabeza a su punta): [0, -1, 0] = al frente, [0, 0, -1] = abajo.", { optional: true }),
  aimAt: S.vec3("Punto del mundo al que apunta.", { optional: true }),
  rotate: S.vec3("Giro que se suma, en grados alrededor de los ejes X, Y, Z del MUNDO, con centro en la cabeza del hueso.", { optional: true }),
  twist: S.num("Giro sobre su propio eje, en grados.", { optional: true }),
  move: S.vec3("Desplazamiento en el mundo (la cadera: agacharse, echar el cuerpo adelante).", { optional: true }),
  scale: S.num("Escala del hueso y de lo que cuelga de él (1 = reposo).", { optional: true, min: 0.01, max: 100 }),
  reach: S.vec3("Punto del mundo al que debe llegar la PUNTA del hueso girando su cadena (cinemática inversa).", { optional: true }),
  chain: S.int("Con reach: huesos que giran, contando este (por defecto 2: en antebrazo.l, antebrazo y brazo).", { optional: true, min: 1, max: 64 }),
  pole: S.vec3("Con reach: punto del mundo hacia el que se dobla la articulación de en medio (codo, rodilla).", { optional: true }),
  hand: S.any(HAND, { optional: true, nullable: true, names: "object" }),
}

const LIMIT_IN = {
  hinge: S.vec3("Bisagra: dirección del mundo hacia la que se dobla, en reposo.", { optional: true }),
  range: S.arr(S.num("Grados."), "Bisagra: de cuánto a cuánto se dobla, desde estirado.", { optional: true, min: 2, max: 2 }),
  cone: S.num("Cono: grados que puede apartarse.", { optional: true, min: 0, max: 180 }),
  around: S.vec3("Cono: dirección del mundo de la que se aparta, en reposo.", { optional: true }),
  twist: S.arr(S.num("Grados."), "Giro sobre su propio eje, de cuánto a cuánto.", { optional: true, min: 2, max: 2 }),
}

type PoseResult = { pose: Pose; /** Cuántos dedos de cada mano tocan lo que coge. */ fingers: Record<string, number>; reached: Record<string, { target: Vec3; distance: number; chain: string[]; pinned?: true; crosses?: string }>; over: Over[]; swivels: { bone: string; by: number }[]; /** Cuánto se ha inclinado (grados) y agachado (metros) para que lleguen las manos. */ helped: { leans?: number; crouches?: number } }

/**
 * Lo que hace el cuerpo para que lleguen unas manos a las que no les da el brazo: echarse hacia allí y agacharse, con los pies donde estaban. Lo mismo que
 * al animar (src/rig/tasks.ts), en un instante. null si no es un cuerpo o ni así llegan más cerca.
 */
function stretched(rigObj: RigObj, pose: Pose, W: Mat4, wanted: readonly { bone: string; to: Vec3 }[]): Pose | null {
  const { rig } = rigObj, body = bodyOf(rig), back = m4.invert(W)
  if (!body || !wanted.length) return null
  const tasks = new Tasks(rig, wanted.map(({ bone, to }): Move => ({ name: bone, bone, start: 0, end: 0, ease: "smooth", goal: to })), { frame: () => back, rides: () => null, up: () => v3.norm(m4.dir(back, [0, 0, 1])), before: () => pose })
  return tasks.at(1, pose, () => {})
}

/** Aplica intenciones por hueso sobre una pose: padres antes que hijos, cinemática inversa al final. */
function applyPose(tx: Tx, rigObj: RigObj, base: Pose, spec: Record<string, unknown>, limits?: Limits, pins: string[] = [], helps = false): PoseResult {
  const bones = rigObj.rig.bones, before = evalPose(bones, base), over: Over[] = [], swivels: PoseResult["swivels"] = []
  const F = frameOf(tx, rigObj)
  if (!spec || typeof spec !== "object" || Array.isArray(spec))
    throw new KultureError("bad_params", "`bones` es un objeto { hueso: { aim | rotate | reach… } }.", { path: "bones", example: { "brazo.l": { aim: [0, -1, 0] } } })
  const entries = Object.entries(spec)
    .map(([name, raw]) => {
      const i = boneIndex(rigObj.rig, name, `bones.${name}`)
      if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new KultureError("bad_params", `bones.${name} debe ser un objeto con lo que hace ese hueso.`, { path: `bones.${name}`, hint: `Claves: ${Object.keys(BONE_POSE).join(", ")}.`, example: { [name]: { aim: [0, -1, 0] } } })
      const v = validate(raw as Record<string, unknown>, BONE_POSE, `bones.${name}`)
      if ((v.chain !== undefined || v.pole) && !v.reach) throw new KultureError("bad_params", `bones.${name}: chain y pole solo valen con reach.`, { path: `bones.${name}`, example: { [name]: { reach: [0.4, -0.3, 1.2], pole: [0.4, 0.3, 1.2] } } })
      for (const k of ["aim"] as const) if (v[k] && v3.len(v[k]) < 1e-9) throw new KultureError("bad_params", `bones.${name}.${k} es un vector nulo: no indica ninguna dirección.`, { path: `bones.${name}.${k}` })
      return { name, i, v }
    })
    .sort((a, b) => a.i - b.i)
  let pose: Pose = { ...base }
  const aimOne = (name: string, i: number, v: Record<string, any>) => {
    if (v.aim) pose = aim(bones, pose, name, F.dir(v.aim))
    if (v.aimAt) {
      const posed = evalPose(bones, pose)
      const d = v3.sub(F.point(v.aimAt), posed.head[i])
      if (v3.len(d) > 1e-9) pose = aim(bones, pose, name, d)
    }
  }
  for (const { name, i, v } of entries) {
    if (v.reset) {
      const { [name]: _gone, ...rest } = pose
      pose = rest
    }
    aimOne(name, i, v)
    if (v.rotate) pose = rotateWorld(evalPose(bones, pose), pose, name, F.rot(qeuler(v.rotate)))
    if (v.twist) pose = twist(pose, name, v.twist)
    if (v.move) pose = moveWorld(evalPose(bones, pose), pose, name, F.dir(v.move))
    if (v.scale !== undefined) pose = { ...pose, [name]: { ...pose[name], s: v.scale } }
  }
  // Lo que se ha apuntado o girado, dentro de lo que da cada articulación; el brazo que se va a colocar con reach, después
  const held = (names: Iterable<string>) => {
    const r = enforce(bones, limits, pose, names)
    pose = r.pose
    over.push(...r.over)
  }
  held(entries.filter((e) => !e.v.reach).map((e) => e.name))
  const reached: PoseResult["reached"] = {}, helped: PoseResult["helped"] = {}
  const moved = new Set<string>()
  for (const { name, v } of entries) {
    if (!v.reach) continue
    // La mano (o el pie) llega con el brazo entero: gira el codo, que es la bisagra, y la muñeca se queda como estaba
    const arm = v.chain === undefined ? hingeOf(bones, limits, name) : name, chain = v.chain ?? 2
    const r = reachWithin(bones, limits, pose, arm, F.point(v.reach), chain, v.pole ? F.point(v.pole) : undefined, name)
    pose = r.pose
    over.push(...r.over)
    if (v.pole && r.swivel > 5) swivels.push({ bone: arm, by: r.swivel })
    for (const c of chainOf(bones, arm, chain)) moved.add(c)
    const turned = chainOf(bones, arm, chain)
    reached[name] = { target: v.reach, distance: r.distance * F.scale, chain: arm === name ? turned : [name, ...turned], ...(r.crosses ? { crosses: v.pole ? "con ese `pole`: quítalo y buscará otra postura" : "y no hay postura que lo rodee: acerca el objetivo a su lado o gira el tronco" } : {}) }
  }
  // A la mano que no le da el brazo la ayuda el cuerpo; si se ha dicho con qué cadena o hacia dónde va el codo, no
  const arms = helps ? (bodyOf(rigObj.rig)?.arms ?? []).flatMap((a) => (a.end ? [a.end] : [])) : [], hands = entries.filter((e) => e.v.reach && arms.includes(e.name))
  if (hands.some((e) => reached[e.name].distance > 0.001) && hands.every((e) => e.v.chain === undefined && !e.v.pole)) {
    const low = pose, help = stretched(rigObj, pose, worldMatrix(tx.state, rigObj), hands.map((e) => ({ bone: e.name, to: e.v.reach as Vec3 }))), at = help && evalPose(bones, help), far = at && hands.map((e) => v3.dist(at.tail[e.i], F.point(e.v.reach)) * F.scale)
    if (help && far!.every((d, n) => d < reached[hands[n].name].distance + 1e-3) && far!.some((d, n) => d < reached[hands[n].name].distance - 1e-3)) {
      pose = help
      hands.forEach((e, n) => { reached[e.name] = { target: e.v.reach, distance: far![n], chain: reached[e.name].chain } })
      const stands = (p: Posed): { hips: number; lean: number } => { const b = bodyOf(rigObj.rig)!, r = p.index.get(b.root)!, d = v3.norm(m4.dir(worldMatrix(tx.state, rigObj), v3.sub(p.tail[p.index.get(b.spine.at(-1) ?? b.root)!], p.head[r]))); return { hips: F.world(p.head[r])[2], lean: (Math.acos(Math.max(-1, Math.min(1, d[2]))) * 180) / Math.PI } }, was = stands(evalPose(bones, low)), is = stands(at!)
      if (is.lean - was.lean > 3) helped.leans = Math.round(is.lean - was.lean)
      if (was.hips - is.hips > 0.02) helped.crouches = r3(was.hips - is.hips)
    }
  }
  // Lo clavado vuelve a su sitio: el pie donde estaba y como estaba, aunque la cadera haya bajado
  for (const name of pins) {
    const i = before.index.get(name)!, up = bones[i].parent!, k = before.index.get(up)!, spot = before.head[i], joint = before.head[k], line = v3.norm(v3.sub(spot, before.head[before.index.get(bones[k].parent!)!]))
    const off = v3.sub(joint, before.head[before.index.get(bones[k].parent!)!]), side = v3.sub(off, v3.scale(line, v3.dot(off, line)))
    // Si ya estaba doblada, sigue doblada hacia el mismo lado
    const r = reachWithin(bones, limits, pose, up, spot, 2, v3.len(side) > 0.12 * v3.len(off) ? v3.add(evalPose(bones, pose).head[before.index.get(bones[k].parent!)!], side) : undefined)
    pose = r.pose
    const after = evalPose(bones, pose)
    if (!entries.some((e) => e.name === name)) pose = { ...pose, [name]: { ...pose[name], q: qmul(qconj(after.frame[i]), before.q[i]) } }
    held([name])
    reached[name] = { target: rv(F.world(spot)), distance: r.distance * F.scale, chain: chainOf(bones, up, 2), pinned: true, ...(r.crosses ? { crosses: "al quedarse ahí: mueve menos el cuerpo o no lo claves" } : {}) }
  }
  // Lo que se pidió apuntar dentro de una cadena que movió la cinemática inversa se vuelve a apuntar
  if (moved.size) for (const { name, i, v } of entries) if ((v.aim || v.aimAt) && !v.reach && [...ancestorsOf(bones, name)].some((a) => moved.has(a))) aimOne(name, i, v)
  // Los dedos, lo último: con la mano ya donde va
  const fingers: PoseResult["fingers"] = {}
  for (const { name, v } of entries) {
    if (v.hand === undefined) continue
    const path = `bones.${name}.hand`, own = handHere(rigObj.rig, name, path).fingers.flatMap((f) => f.bones)
    pose = Object.fromEntries(Object.entries(pose).filter(([b]) => !own.includes(b)))
    if (v.hand === null) continue
    const wish = handWish(v.hand, path), on = wish.on ? holdOf(tx, rigObj.id, wish.on, `${path}.on`) : [], posed: Obj = { ...rigObj, rig: { ...rigObj.rig, pose } }
    const { curl, touching } = fingersFor({ ...tx.state, objects: new Map(tx.state.objects).set(rigObj.id, posed) }, rigObj.id, name, wish, on, path)
    pose = withCurl(pose, curl, 1)
    if (touching === undefined) continue
    fingers[name] = touching
    if (!touching) tx.warnings.push(missed(name, on))
  }
  return { pose: cleanPose(pose), fingers, reached, over, swivels, helped }
}
/** La articulación que se dobla para llevar este hueso a un sitio: él, o su padre si el que tiene bisagra es ése. */
function hingeOf(bones: readonly Bone[], limits: Limits | undefined, name: string): string {
  const up = bones.find((b) => b.name === name)!.parent
  return !limits?.[name]?.hinge && up !== null && limits?.[up]?.hinge ? up : name
}

/** Lo que no ha podido ser por los límites, con sus números. */
function limitWarnings(limits: Limits | undefined, { over, swivels }: PoseResult): string[] {
  const deg = (n: number) => Math.round(n), out = over.map((o) => {
    if (o.what === "bend") return `«${o.bone}» no se dobla tanto: se pasaba ${deg(o.over)}° y se ha quedado en ${deg(o.limit)}° (0 = estirado).`
    if (o.what === "side") return `«${o.bone}» no se dobla hacia ese lado (se desviaba ${deg(o.over)}°): solo hacia el suyo.`
    if (o.what === "twist") return `«${o.bone}» no gira tanto sobre sí mismo: se pasaba ${deg(o.over)}° y se ha quedado en ${deg(o.limit)}°.`
    return `«${o.bone}» no llega tan lejos: se pasaba ${deg(o.over)}° de los ${deg(o.limit)}° que puede apartarse${limits?.[o.bone]?.around ? "" : " de su reposo"}, y se ha quedado en el tope.`
  })
  out.push(...swivels.map((s) => `Con «${s.bone}» hacia ese pole la postura no es posible: se ha apartado ${deg(s.by)}°, lo justo para que lo sea.`))
  if (out.length) out[out.length - 1] += " Son los límites del esqueleto: limits: false los salta y rig.limits los cambia."
  return out
}

/** Avisos de los objetivos que no se alcanzan, con lo que hace falta para alcanzarlos. */
function reachWarnings(tx: Tx, rigObj: RigObj, pose: Pose, reached: PoseResult["reached"], limits: Limits | undefined): string[] {
  const out: string[] = []
  const posed = evalPose(rigObj.rig.bones, pose)
  const F = frameOf(tx, rigObj)
  for (const [name, r] of Object.entries(reached)) {
    if (r.crosses) out.push(`Para llevar «${name}» a ${JSON.stringify(rv(r.target))}, el brazo atraviesa el cuerpo ${r.crosses}.`)
    if (r.distance <= 0.001) continue
    const chain = r.chain
    const length = chain.reduce((s, c) => s + boneLength(rigObj.rig.bones[posed.index.get(c)!]) * posed.scale[posed.index.get(c)!], 0) * F.scale
    const base = F.world(posed.head[posed.index.get(chain[chain.length - 1])!])
    const away = v3.dist(base, r.target), pull = r.pinned ? "mueve menos el cuerpo o no lo claves" : "acerca el objetivo, alarga chain o mueve el cuerpo (move en la cadera)"
    // Si por largo llega, lo que lo impide es una articulación
    const why = away > length ? `La cadena (${chain.join(", ")}) mide ${r3(length)} m y el objetivo está a ${r3(away)} m de su base` : limits ? `Por largo llegaría, pero la postura se sale de los límites de ${chain.join(", ")}` : `Está demasiado cerca de la base de la cadena (${chain.join(", ")})`
    out.push(`«${name}» ${r.pinned ? "no puede quedarse en" : "no llega a"} ${JSON.stringify(rv(r.target))}: se queda a ${r3(r.distance)} m. ${why}: ${pull}.`)
  }
  return out
}

defineOp({
  name: "rig.pose",
  label: "Posar",
  summary:
    "Posa huesos con intenciones, nunca con ángulos sueltos. Por hueso: aim (dirección del mundo), aimAt (punto), rotate (grados en ejes del mundo), twist (sobre su eje), move, scale, reset y reach (la punta llega a un punto; a una mano, si no le da el brazo, la ayuda el cuerpo: se inclina y se agacha con los pies quietos; con `chain`, girando solo esos huesos, y con `pole`, hacia donde se dobla el codo o la rodilla) y hand (los dedos: un gesto, o { on } para cerrarlos sobre algo). Se suma a la pose actual (reset: true parte del reposo; from, de una pose guardada). Devuelve dónde queda cada hueso y avisa si un objetivo no se alcanza.",
  params: {
    target: S.ref("Esqueleto."),
    bones: S.any("{ hueso: { aim | aimAt | rotate | twist | move | scale | reset | reach, chain, pole } }. Las coordenadas van en el mundo.", { optional: true }),
    reset: S.bool("Partir del reposo (todo el esqueleto).", { default: false }),
    from: S.str("Partir de una pose guardada (rig.save).", { optional: true }),
    pin: S.arr(S.str("Hueso."), "Huesos que se quedan clavados donde están mientras el resto se mueve: los pies al agacharse, las manos en una mesa. Rodillas y codos se doblan solos.", { optional: true }),
    limits: S.bool("Respetar hasta dónde gira cada articulación.", { default: true }),
    body: S.bool("Si a una mano con reach no le llega el brazo, el cuerpo se inclina y se agacha lo justo, con los pies quietos. Con false, solo el brazo.", { default: true }),
  },
  examples: [
    { target: "esqueleto", bones: { "brazo.l": { aim: [0.3, -1, -0.4] }, "cabeza": { rotate: [0, 0, 20] } } },
    { target: "esqueleto", bones: { "antebrazo.r": { reach: [-0.3, -0.35, 1.2], pole: [-0.5, 0.2, 1.1] } } },
    { target: "esqueleto", bones: { "cadera": { move: [0, 0, -0.25] } }, pin: ["pie.l", "pie.r"] },
    { target: "esqueleto", bones: { "mano.r": { reach: [-0.2, -0.05, 1] } } },
    { target: "esqueleto", bones: { "mano.l": { hand: { on: "pomelo" } }, "mano.r": { hand: "fist" } } },
    { target: "esqueleto", reset: true },
  ],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    let base: Pose = p.reset ? {} : rig.pose
    if (p.from !== undefined) {
      const names = Object.keys(rig.poses)
      if (!rig.poses[p.from]) throw new KultureError("not_found", `No hay ninguna pose guardada "${p.from}".`, { path: "from", hint: `Poses guardadas: ${names.join(", ") || "(ninguna; guárdalas con rig.save)"}.${suggest(p.from, names)}` })
      base = rig.poses[p.from]
    }
    if (!p.bones && !p.reset && p.from === undefined)
      throw new KultureError("bad_params", "Indica `bones` (qué hace cada hueso), `reset: true` o `from`.", { example: { op: "rig.pose", target: rigObj.id, bones: { "brazo.l": { aim: [0, -1, 0] } } } })
    const spec = (p.bones ?? {}) as Record<string, Record<string, unknown>>
    const limits = p.limits ? rig.limits : undefined, pins = pinnable(rig, p.pin)
    const result = applyPose(tx, rigObj, base, spec, limits, pins, p.body), { pose, reached, fingers } = result
    tx.update(rigObj.id, { rig: { ...rig, pose } })
    tx.warnings.push(...limitWarnings(limits, result), ...reachWarnings(tx, rigObj, pose, reached, limits))
    const names = [...new Set([...Object.keys(spec), ...pins])]
    const report = names.length ? boneReport(tx, rigObject(tx, rigObj.id), names) : []
    const last = report[report.length - 1]
    if (last) tx.focus(last.head)
    else tx.focus(rigObj.id)
    return {
      id: rigObj.id,
      posed: Object.keys(pose).length,
      ...result.helped,
      ...(report.length ? { bones: report.map((b) => ({ ...b, ...(reached[b.name] ? { reach: { distance: r3(reached[b.name].distance), reached: reached[b.name].distance <= 0.001 } } : {}), ...(b.name in fingers ? { fingers: fingers[b.name] } : {}) })) } : {}),
    }
  },
})

defineOp({
  name: "rig.limits",
  label: "Límites de giro",
  summary:
    "Hasta dónde gira cada hueso. rig.create ya los pone en bípedos y cuadrúpedos; con esto se cambian, se le ponen a un esqueleto hecho a mano o antiguo (`template`, por los nombres de los huesos) o se quitan (`clear`, o null en un hueso). Dos clases: `hinge`, una bisagra que solo se dobla hacia un lado (codo, rodilla, tapa), y `cone`, cuánto puede apartarse de una dirección (hombro, cuello). rig.pose los respeta y avisa.",
  params: {
    target: S.ref("Esqueleto."),
    template: S.enum(["biped", "quadruped"], "Pone los de una persona o un animal a los huesos que se llamen como en la plantilla.", { optional: true }),
    bones: S.any("{ hueso: { hinge, range, cone, around, twist } | null }. hinge: dirección del mundo hacia la que se dobla, en reposo ([0, -1, 0] = al frente); para doblarse hacia otro lado, el hueso padre gira sobre sí mismo hasta donde le deje su twist. range: [mínimo, máximo] en grados desde estirado. cone: grados que se aparta de `around` (por defecto, su reposo). twist: [mínimo, máximo] sobre su eje.", { optional: true }),
    clear: S.bool("Quitarlos todos.", { default: false }),
  },
  examples: [
    { target: "esqueleto", template: "biped" },
    { target: "esqueleto", bones: { "cuello": { cone: 30, twist: [-40, 40] }, "pierna.l": { hinge: [0, 1, 0], range: [0, 120] }, "cabeza": null } },
  ],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target), rig = rigObj.rig, F = frameOf(tx, rigObj)
    if (!p.template && !p.bones && !p.clear) throw new KultureError("bad_params", "Di qué límites: `template`, `bones` o `clear: true`.", { example: { op: "rig.limits", target: rigObj.id, template: "biped" } })
    const limits: { [b: string]: Limit } = p.clear ? {} : { ...rig.limits, ...(p.template ? templateLimits(p.template, rig.bones) : {}) }
    if (p.template && !Object.keys(templateLimits(p.template, rig.bones)).length) tx.warnings.push("Ningún hueso se llama como en la plantilla (brazo.l, antebrazo.l, muslo.l, pierna.l, cuello…): dilos en `bones`.")
    if (p.bones !== undefined && (typeof p.bones !== "object" || Array.isArray(p.bones))) throw new KultureError("bad_params", "`bones` es un objeto { hueso: { hinge, range, cone, around, twist } }.", { path: "bones", example: { bones: { "cuello": { cone: 30 } } } })
    for (const [name, raw] of Object.entries((p.bones ?? {}) as Record<string, unknown>)) {
      const path = `bones.${name}`, bone = rig.bones[boneIndex(rig, name, path)]
      if (raw === null) {
        delete limits[name]
        continue
      }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new KultureError("bad_params", `${path} es un objeto, o null para quitar el límite.`, { path, example: { [name]: { cone: 30 } } })
      const v = validate(raw as Record<string, unknown>, LIMIT_IN, path) as { hinge?: Vec3; range?: [number, number]; cone?: number; around?: Vec3; twist?: [number, number] }
      for (const k of ["range", "twist"] as const) if (v[k] && v[k][0] > v[k][1]) throw new KultureError("bad_params", `${path}.${k} va de menor a mayor.`, { path: `${path}.${k}`, received: v[k], example: { [k]: [v[k][1], v[k][0]] } })
      if (v.hinge && !bone.parent) throw new KultureError("bad_params", `«${name}» no cuelga de ningún hueso: no hay respecto a qué doblarse.`, { path: `${path}.hinge` })
      if (v.range && !v.hinge) throw new KultureError("bad_params", `${path}: range es de una bisagra; falta hinge, hacia dónde se dobla.`, { path, example: { [name]: { hinge: [0, -1, 0], range: v.range } } })
      const { easy, clear } = v.hinge && limits[name]?.hinge ? limits[name] : ({} as Limit)
      limits[name] = { ...v, ...(v.hinge ? { hinge: v3.norm(F.dir(v.hinge)) } : {}), ...(v.around ? { around: v3.norm(F.dir(v.around)) } : {}), ...(easy ? { easy } : {}), ...(clear ? { clear } : {}) }
    }
    const { limits: _old, ...rest } = rig, empty = !Object.keys(limits).length
    tx.update(rigObj.id, { rig: { ...rest, ...(empty ? {} : { limits }) } })
    tx.focus(rigObj.id)
    // La pose de ahora no se toca, pero se dice si ya no cabe
    const now = enforce(rig.bones, limits, rig.pose, Object.keys(limits)).over
    if (now.length) tx.warnings.push(`La pose actual se pasa de los límites nuevos en ${[...new Set(now.map((o) => `«${o.bone}»`))].join(", ")}: se queda como está hasta que vuelvas a posarlos.`)
    return { id: rigObj.id, limited: Object.keys(limits) }
  },
})

defineOp({
  name: "rig.mirror",
  label: "Reflejar pose",
  summary: "Copia la pose de un lado al otro (los huesos «.l» a sus parejas «.r», o al revés), reflejada. El centro no cambia.",
  params: {
    target: S.ref("Esqueleto."),
    from: S.enum(["l", "r"], "Lado que se copia.", { default: "l" }),
  },
  examples: [{ target: "esqueleto", from: "l" }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    const names = new Set(rig.bones.map((b) => b.name))
    const pose: { [b: string]: BonePose } = { ...rig.pose }
    const pairs: string[] = []
    for (const b of rig.bones) {
      if (sideOf(b.name) !== p.from) continue
      const o = otherSide(b.name)!
      if (!names.has(o)) continue
      const m = mirrorBonePose(rig.pose[b.name])
      if (m) pose[o] = m
      else delete pose[o]
      pairs.push(o)
    }
    if (!pairs.length) throw new KultureError("no_effect", `No hay parejas de huesos «.${p.from}» / «.${p.from === "l" ? "r" : "l"}» en «${rigObj.id}».`, { hint: "Los reflejos emparejan huesos por el final del nombre: brazo.l ↔ brazo.r." })
    tx.update(rigObj.id, { rig: { ...rig, pose: cleanPose(pose) } })
    tx.focus(rigObj.id)
    return { id: rigObj.id, changed: pairs }
  },
})

defineOp({
  name: "rig.flip",
  label: "Voltear pose",
  summary: "Da la vuelta a la pose: lo que hace el lado izquierdo lo hace el derecho y al revés, y el centro se refleja. Es la otra mitad de un paso: pose de contacto con el pie izquierdo delante → la misma con el derecho.",
  params: { target: S.ref("Esqueleto.") },
  examples: [{ target: "esqueleto" }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const pose = flipPose(rigObj.rig.bones, rigObj.rig.pose)
    tx.update(rigObj.id, { rig: { ...rigObj.rig, pose } })
    tx.focus(rigObj.id)
    return { id: rigObj.id, posed: Object.keys(pose).length }
  },
})

defineOp({
  name: "rig.save",
  label: "Guardar pose",
  summary: "Guarda la pose actual con un nombre (para volver a ella con rig.pose { from } o usarla como clave de animación). Con `delete: true`, borra la pose guardada.",
  params: {
    target: S.ref("Esqueleto."),
    name: S.str("Nombre de la pose."),
    delete: S.bool("Borrar esa pose guardada.", { default: false }),
  },
  examples: [{ target: "esqueleto", name: "saludo" }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    const poses: Record<string, Pose> = { ...rig.poses }
    if (p.delete) {
      if (!poses[p.name]) {
        const names = Object.keys(poses)
        throw new KultureError("not_found", `No hay ninguna pose guardada "${p.name}".`, { path: "name", hint: `Poses guardadas: ${names.join(", ") || "(ninguna)"}.${suggest(p.name, names)}` })
      }
      delete poses[p.name]
    } else poses[p.name] = cleanPose(rig.pose)
    tx.update(rigObj.id, { rig: { ...rig, poses } })
    tx.focus(rigObj.id)
    return { id: rigObj.id, poses: Object.keys(poses), ...(p.delete ? { deleted: p.name } : { saved: p.name, replaced: !!rig.poses[p.name] }) }
  },
})

// ------------------------------------------------------------------ animación

function clipOf(rigObj: RigObj, name: string, path = "clip"): Clip {
  const c = rigObj.rig.clips[name]
  if (!c) {
    const names = Object.keys(rigObj.rig.clips)
    throw new KultureError("not_found", `«${rigObj.id}» no tiene ninguna animación "${name}".`, {
      path,
      hint: `Animaciones: ${names.join(", ") || "(ninguna; créala con anim.create)"}.${suggest(name, names)}`,
      example: { op: "anim.create", target: rigObj.id, name, duration: 1 },
    })
  }
  return c
}

export const clipSummary = (name: string, c: Clip) => ({ clip: name, duration: c.duration, loop: c.loop, keys: c.keys.map((k) => ({ t: r3(k.t), ease: k.ease, bones: Object.keys(k.pose).length, ...(k.pins?.length ? { pin: k.pins } : {}) })) })

defineOp({
  name: "anim.create",
  label: "Crear animación",
  summary: "Crea una animación (vacía) en un esqueleto, o cambia la duración y el bucle de una que ya existe. Las poses clave se ponen con anim.key.",
  params: {
    target: S.ref("Esqueleto."),
    name: S.str("Nombre de la animación (andar, saludo…)."),
    duration: S.num("Duración en segundos.", { default: 1, min: 0.01, max: 3600 }),
    loop: S.bool("Se repite en bucle (de la última clave vuelve a la primera).", { default: true }),
    ease: S.enum(["flow", "smooth", "linear", "step"], "Cambia cómo se llega a TODAS las claves que ya tiene.", { optional: true }),
  },
  examples: [{ target: "esqueleto", name: "andar", duration: 1, loop: true }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    const old = rig.clips[p.name]
    if (old && old.keys.some((k) => k.t > p.duration + 1e-9))
      throw new KultureError("bad_params", `«${p.name}» tiene claves más allá de ${p.duration} s.`, { path: "duration", hint: `Su última clave está en ${r3(old.keys[old.keys.length - 1].t)} s: bórrala antes con anim.delete o usa una duración mayor.` })
    const clip: Clip = { duration: p.duration, loop: p.loop, keys: (old?.keys ?? []).map((k) => (p.ease ? { ...k, ease: p.ease as Ease } : k)) }
    tx.update(rigObj.id, { rig: { ...rig, clips: { ...rig.clips, [p.name]: clip } } })
    tx.focus(rigObj.id)
    return { id: rigObj.id, ...clipSummary(p.name, clip), ...(old ? { updated: true } : { created: true }) }
  },
})

defineOp({
  name: "anim.key",
  label: "Poner pose clave",
  summary:
    "Pone una pose clave en un instante de una animación: la pose actual del esqueleto (o una guardada con `pose`; `flip: true` la pone volteada, para la otra mitad de un paso). `ease` es cómo se llega a esta clave desde la anterior: flow pasa por ella sin pararse (y se para donde el movimiento da la vuelta), smooth se para en todas, linear va a velocidad constante y step salta. `pin` deja apoyados unos huesos desde esta clave hasta la siguiente: el pie que pisa no resbala. Si ya había una clave en ese instante, la sustituye.",
  params: {
    target: S.ref("Esqueleto."),
    clip: S.str("Animación."),
    time: S.num("Instante en segundos (de 0 a la duración).", { min: 0 }),
    pose: S.str('Pose guardada que se usa (por defecto, la actual; "rest" = reposo).', { optional: true }),
    flip: S.bool("Poner la pose volteada (izquierda ↔ derecha).", { default: false }),
    ease: S.enum(["flow", "smooth", "linear", "step"], "Cómo se llega a esta clave desde la anterior.", { default: "flow" }),
    pin: S.arr(S.str("Hueso."), "Huesos apoyados desde esta clave hasta la siguiente (con su nombre en la clave, aunque sea volteada): van rectos de un sitio al otro, o no se mueven si es el mismo, y la pierna o el brazo se dobla solo. Al rehacer una clave se conservan los suyos ([] los suelta). Para andar lo pone anim.plant.", { optional: true }),
  },
  examples: [
    { target: "esqueleto", clip: "andar", time: 0 },
    { target: "esqueleto", clip: "andar", time: 0.5, flip: true },
    { target: "esqueleto", clip: "agacharse", time: 1, pin: ["pie.l", "pie.r"] },
  ],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const rig = rigObj.rig
    const clip = clipOf(rigObj, p.clip)
    if (p.time > clip.duration + 1e-9)
      throw new KultureError("bad_params", `${p.time} s queda fuera de «${p.clip}», que dura ${clip.duration} s.`, { path: "time", hint: "Alarga la animación con anim.create { name, duration } (conserva sus claves)." })
    let pose: Pose = rig.pose
    if (p.pose === "rest") pose = {}
    else if (p.pose !== undefined) {
      const names = Object.keys(rig.poses)
      if (!rig.poses[p.pose]) throw new KultureError("not_found", `No hay ninguna pose guardada "${p.pose}".`, { path: "pose", hint: `Poses guardadas: ${names.join(", ") || "(ninguna; guárdalas con rig.save)"}, o "rest".${suggest(p.pose, names)}` })
      pose = rig.poses[p.pose]
    }
    if (p.flip) pose = flipPose(rig.bones, pose)
    // Y los gestos de sus mallas, los que no manda un hueso
    const faces = skinnedBy(tx.state, rigObj.id).filter((o) => o.morphs), morphs = Object.fromEntries(faces.map((o) => {
      const { keys, on } = o.morphs!, own = Object.keys(keys).filter((k) => !keys[k].drive)
      return [o.id, Object.fromEntries(own.map((k) => [k, on[(p.flip && otherSide(k)) || k] ?? 0]))]
    }))
    // Rehacer una clave no suelta los pies que tenía clavados
    const pins = p.pin ? pinnable(rig, p.pin) : (clip.keys.find((k) => Math.abs(k.t - p.time) <= 1e-6)?.pins ?? []), soles = pins.some((b) => !rig.soles?.[b]) ? { ...measureSoles(tx.state, rigObj, pins), ...rig.soles } : rig.soles
    const keys = clip.keys.filter((k) => Math.abs(k.t - p.time) > 1e-6)
    const replaced = keys.length !== clip.keys.length
    keys.push({ t: p.time, ease: p.ease as Ease, pose: cleanPose(pose), ...(pins.length ? { pins } : {}), ...(faces.length ? { morphs } : {}) })
    keys.sort((a, b) => a.t - b.t)
    const next: Clip = { ...clip, keys }
    tx.update(rigObj.id, { rig: { ...rig, ...(soles ? { soles } : {}), clips: { ...rig.clips, [p.clip]: next } } })
    if (clip.loop && Math.abs(p.time - clip.duration) < 1e-9 && keys.some((k) => k.t < 1e-9))
      tx.warnings.push(`En bucle, el instante ${clip.duration} s es el mismo que 0 s: la clave del final y la del principio deberían ser la misma pose.`)
    tx.focus(rigObj.id)
    return { id: rigObj.id, ...clipSummary(p.clip, next), ...(replaced ? { replaced: true } : {}) }
  },
})

defineOp({
  name: "anim.plant",
  label: "Clavar los pies",
  summary:
    "Que los pies no resbalen: mira en qué tramos de la animación pisa cada pie, lleva sus claves al suelo justo y lo clava ahí mientras pisa (si a una pierna no le llega, baja la cadera). El pie que avanza va por el aire como estaba. Andando en el sitio, el pie que pisa va hacia atrás a velocidad constante, y devuelve a cuántos m/s hay que mover el personaje. Dice en metros cuánto resbalaba y cuánto resbala, y si algún pie se hunde.",
  params: {
    target: S.ref("Esqueleto."),
    clip: S.str("Animación."),
    feet: S.arr(S.str("Hueso."), "Qué huesos son los pies (por defecto, los que llegan al suelo en reposo).", { optional: true }),
    on: S.refs("Sobre qué pisa de verdad, si no es llano: una rampa, una escalera, unas piedras. Cada pie va a la altura y con la inclinación de lo que tiene debajo, donde esté el personaje cuando suena la animación (o ahora, si no suena). Para subir andando: anim.walk, que lo hace solo.", { optional: true }),
    ground: S.num("Altura del suelo en el mundo (por defecto, donde pisa en reposo).", { optional: true }),
    within: S.num("Hasta qué altura se entiende que un pie está pisando en una clave, en metros (por defecto, el 3 % de la altura del esqueleto).", { optional: true, min: 0.0001, max: 100 }),
    off: S.bool("Al revés: suelta los pies clavados de la animación (las claves se quedan como están).", { default: false }),
  },
  examples: [{ target: "esqueleto", clip: "andar" }, { target: "perro", clip: "trote", within: 0.04 }, { target: "esqueleto", clip: "bailar", on: "rampa" }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target), rig = rigObj.rig, clip = clipOf(rigObj, p.clip), size = frameOf(tx, rigObj).scale, mm = (v: number) => Math.round(v * size * 1e4) / 1e4
    const put = (next: RigDef, c: Clip) => tx.update(rigObj.id, { rig: { ...next, clips: { ...next.clips, [p.clip]: c } } })
    const feet = p.feet ? pinnable(rig, p.feet, "feet") : feetOf(rig), free = (k: Clip["keys"][number]) => { const pins = k.pins?.filter((b) => !feet.includes(b)), { pins: _old, ...rest } = k; return { ...rest, ...(pins?.length ? { pins } : {}) } }
    if (p.off) {
      const keys = clip.keys.map(free)
      put(rig, { ...clip, keys })
      return { id: rigObj.id, ...clipSummary(p.clip, { ...clip, keys }) }
    }
    if (clip.keys.length < 2) throw new KultureError("no_effect", `«${p.clip}» necesita al menos dos claves para saber qué pie pisa.`, { hint: "Posa el esqueleto con rig.pose y ponlas con anim.key." })
    if (!feet.length) throw new KultureError("no_effect", `«${rigObj.id}» no tiene pies: ningún hueso con dos por encima llega al suelo en reposo.`, { path: "feet", hint: "Di cuáles son con `feet`.", example: { op: "anim.plant", target: rigObj.id, clip: p.clip, feet: ["pie.l", "pie.r"] } })
    const soles = { ...rig.soles, ...measureSoles(tx.state, rigObj, feet) }, now: RigDef = { ...rig, soles }, ground = groundOf(tx.state, rigObj, Object.fromEntries(feet.map((b) => [b, soles[b]])), p.ground), within = p.within === undefined ? nearGround(rig) : p.within / size
    // Si ya se sabe quién pisa (los pasos y los bailes hechos aquí lo traen dicho), eso; si no, los que están en el suelo, menos el que va de un sitio a otro casi a ras mientras el otro está quieto
    const pinned = p.within === undefined && p.ground === undefined && !!p.on && clip.keys.some((k) => k.pins?.some((b) => feet.includes(b))), found = pinned ? stances(now, clip, ground, feet) : settled(steps(now, clip, ground, within, feet), tall(rig))
    if (!found.length) {
      const h = clip.keys.map((k) => `${r3(k.t)} s: ${feet.map((b) => `${b} ${mm(footOver(now, now.bones.findIndex((x) => x.name === b), k.pose, ground))}`).join(", ")}`)
      throw new KultureError("no_effect", `En «${p.clip}» ningún pie pisa el suelo en dos claves seguidas.`, { path: "within", hint: `Altura de cada pie sobre el suelo, en metros, en cada clave: ${h.slice(0, 8).join("; ")}. Sube \`within\` (ahora ${mm(within)}) o di otro \`ground\`.` })
    }
    const n = clip.keys.length, moved: { t: number; foot: string; up?: number; along?: number }[] = [], even = evenGround(now, clip, found, 0.03 * tall(rig)), before = found.map((s) => drift(now, clip, s, even.speed))
    let missed = 0
    const keys = clip.keys.map((k, i) => {
      const touch = new Set(found.filter((s) => s.key === i || (s.key + 1) % n === i).map((s) => s.bone)), r = toGround(now, k.pose, ground, within, feet, touch, even.shift[i]), pins = [...(free(k).pins ?? []), ...found.filter((s) => s.key === i).map((s) => s.bone)]
      moved.push(...r.moved.map((m) => ({ t: r3(k.t), foot: m.bone, ...(mm(m.by[2]) ? { up: mm(m.by[2]) } : {}), ...(mm(Math.hypot(m.by[0], m.by[1])) ? { along: mm(Math.hypot(m.by[0], m.by[1])) } : {}) })))
      missed = Math.max(missed, r.missed)
      return { ...free(k), pose: cleanPose(r.pose), ...(pins.length ? { pins } : {}) }
    })
    const next: Clip = { ...clip, keys }, after = pinned ? stances(now, next, ground, feet) : settled(steps(now, next, ground, within, feet), tall(rig)), speeds = after.map((s) => ({ s, v: Math.hypot(s.moved[0], s.moved[1]) * size / (s.to - s.from) })), slid = after.map((s) => drift(now, next, s, even.speed)), loose = Math.max(missed, ...after.map((s) => drift(now, next, s)))
    put(now, next)
    if (p.on) return { ...landed(tx, rigObj, now, p.clip, next, after, ground, feet, p.on, mm), slid: mm(Math.max(...before)) }
    // Andando en el sitio el suelo tiene que ir siempre igual de rápido: si no, al mover el personaje algún pie resbala
    const fast = Math.max(...speeds.map((x) => x.v)), slow = Math.min(...speeds.map((x) => x.v)), long = speeds.reduce((a, x) => a + x.s.to - x.s.from, 0), speed = speeds.reduce((a, x) => a + x.v * (x.s.to - x.s.from), 0) / long
    if (fast > SLOW * tall(rig) * size && fast - slow > 0.2 * fast) tx.warnings.push(`El suelo no va siempre a la misma velocidad: ${[...speeds].sort((a, b) => a.v - b.v).filter((_, i, all) => all.length < 5 || i < 2 || i > all.length - 3).map((x) => `${x.s.bone} de ${r3(x.s.from)} a ${r3(x.s.to)} s, ${r3(x.v)} m/s`).join("; ")}${speeds.length < 5 ? "" : ` (los más lentos y los más rápidos de ${speeds.length} tramos)`}. Si mueves el personaje a una velocidad fija, ahí resbalará: ajusta dónde pisa en esas claves o cuándo.`)
    const deep = sunk(now, next, ground, feet)
    if (deep.length) tx.warnings.push(`Se hunde en el suelo: ${deep.map((d) => `${d.bone} ${mm(d.by)} m a los ${r3(d.t)} s`).join(", ")}. Pon ahí otra clave con el pie más alto.`)
    if (loose > 1e-3 * tall(rig)) tx.warnings.push(`Algún pie no llega a su sitio (se aparta ${mm(loose)} m): acerca el pie a la cadera en esas claves.`)
    tx.focus(rigObj.id)
    return {
      id: rigObj.id, clip: p.clip,
      planted: after.map((s, i) => ({ foot: s.bone, from: r3(s.from), to: r3(s.to), moves: mm(v3.len(s.moved)), slides: mm(slid[i]) })),
      slid: mm(Math.max(...before)), slides: mm(Math.max(...slid)),
      ...(speed > SLOW * tall(rig) * size ? { speed: r3(speed) } : {}),
      ...(moved.length ? { adjusted: moved } : {}),
    }
  },
})

/** De los pies que están a ras de suelo, los que pisan: si uno está quieto y otro se mueve deprisa, ese va dando un paso (o arrastrándose), no apoyado. */
function settled(found: readonly Step[], size: number): Step[] {
  const fast = (s: Step): number => Math.hypot(s.moved[0], s.moved[1]) / (s.to - s.from) / size
  return found.filter((s) => fast(s) < 0.3 || !found.some((x) => x.key === s.key && x !== s && fast(x) < 0.04))
}

/** Pone una animación ya clavada en llano sobre lo que hay de verdad debajo del personaje. */
function landed(tx: Tx, rigObj: RigObj, rig: RigDef, name: string, clip: Clip, planted: readonly { bone: string; key: number }[], ground: number, feet: readonly string[], on: readonly string[], mm: (v: number) => number): Record<string, unknown> {
  const o = rigObject(tx, rigObj.id), n = clip.keys.length, play = o.motion?.plays?.find((x) => x.clip === name), rides = play && !!o.motion?.moves?.some((m) => m.bone === undefined), size = tall(rig)
  if (play && rides && clip.loop && (play.end ?? Infinity) - play.start > clip.duration * 1.01) throw new KultureError("unsupported", `«${name}» se repite mientras "${o.id}" avanza: en cada vuelta pisa otro sitio.`, { path: "on", hint: `Que ande con ella: anim.walk { target: "${o.id}", to: …, clip: "${name}" } sube y baja solo por lo que haya.` })
  // Los pies pisan en sitios distintos si el personaje se mueve mientras suena
  const states = clip.keys.map((k) => (rides ? stateAtTime(tx.state, play!.start + (k.t - (play!.from ?? 0)) / (play!.speed ?? 1)) : null)), still = play ? stateAtTime(tx.state, play.start) : tx.state
  const floor = [...new Set(on.flatMap((id) => [tx.obj(id).id, ...descendants(tx.state, id).map((d) => d.id)]))].map((id) => tx.obj(id)).filter((x) => x.kind === "mesh" && !!x.mesh).map((x) => { const t = shownTriangles(x); return new Probe(t.positions, t.normals, worldMatrix(tx.state, x)).many() })
  if (!floor.length) throw new KultureError("bad_params", `${on.map((x) => `"${x}"`).join(", ")} no tiene geometría que pisar.`, { path: "on" })
  const places = clip.keys.map((_, i) => { const s = states[i] ?? still, W = worldMatrix(s, s.objects.get(o.id)!); return { W, back: m4.invert(W) } })
  const touch = clip.keys.map((_, i) => new Set(planted.filter((s) => s.key === i || (s.key + 1) % n === i).map((s) => s.bone)))
  const r = onto(rig, clip, feet.map((b) => rig.bones.findIndex((x) => x.name === b)), touch, ground, (p, k) => {
    // Desde algo por encima del pie: lo que tenga por techo no cuenta
    const w = m4.point(places[k].W, p), top = Math.max(-Infinity, ...floor.map((f) => f.cast([w[0], w[1], w[2] + 0.45 * size * v3.len(m4.dir(places[k].W, [0, 0, 1]))], [0, 0, -1])?.point[2] ?? -Infinity))
    return top > -Infinity ? m4.point(places[k].back, [w[0], w[1], top])[2] : null
  }, size)
  if (r.bare) tx.warnings.push(`En ${r.bare} claves algún pie pisa fuera de ${on.map((x) => `"${x}"`).join(", ")}: ahí se queda como en llano.`)
  // Quien ya lleva puesto debajo el suelo de verdad (lo que se hace con anim.act, o después de andar) no necesita que se cambie su animación: se le sumaría dos veces
  const already = !!play && !!lastWay(o, play.start)?.relief
  if (!already) tx.update(o.id, { rig: { ...rig, clips: { ...o.rig.clips, [name]: r.clip } } })
  // Lo que de verdad queda entre las suelas que pisan y lo que hay debajo, instante a instante y no solo en las claves
  const next = rigObject(tx, o.id), used = next.rig.clips[name], from = play ? play.start + (play.fade ?? 0) : 0, to = play ? Math.min((play.end ?? Infinity), play.start + (clip.duration) / (play.speed ?? 1)) : clip.duration, N = 60
  let sinks = 0, apart = 0
  for (let k = 0; k < N && to > from; k++) {
    const t = from + ((to - from) * (k + 0.5)) / N, s = play ? stateAtTime(tx.state, t) : tx.state, x = s.objects.get(o.id)! as RigObj, W = worldMatrix(s, x), local = play ? ((((t - play.start) * (play.speed ?? 1) + (play.from ?? 0)) % clip.duration) + clip.duration) % clip.duration : t, at = evalPose(rig.bones, play ? x.rig.pose : playPose(next.rig, used, t)), down = [...used.keys].reverse().find((q) => q.t <= local + 1e-6)?.pins ?? []
    for (const b of feet) if (down.includes(b)) {
      const off = soleAt(rig, at, rig.bones.findIndex((q) => q.name === b)).flatMap((q) => { const w = m4.point(W, q), top = Math.max(-Infinity, ...floor.map((f) => f.cast([w[0], w[1], w[2] + 0.2 * size * v3.len(m4.dir(W, [0, 0, 1]))], [0, 0, -1])?.point[2] ?? -Infinity)); return top > -Infinity ? [w[2] - top] : [] })
      if (off.length) (sinks = Math.max(sinks, -Math.min(...off))), (apart = Math.max(apart, Math.min(...off)))
    }
  }
  const metre = v3.len(m4.dir(places[0].W, [0, 0, 1])), worst = Math.max(sinks, apart, already ? 0 : r.missed * metre)
  if (worst > 0.004 * size * metre) tx.warnings.push(`Algún pie se aparta ${r3(worst)} m de lo que pisa: ${r.missed > 1e-3 * size ? "el suelo sube o baja demasiado para el paso" : "mientras pisa se mueve, o ahí hay un canto"}.`)
  tx.focus(o.id)
  return { id: o.id, clip: name, on, planted: planted.length, low: mm(r.low), high: mm(r.high), tilts: Math.round(r.tilt * 10) / 10, gap: r3(Math.max(apart, already ? 0 : r.missed * metre)), sinks: r3(sinks), ...(already ? { already: true } : {}) }
}

defineOp({
  name: "anim.goto",
  label: "Ir a un instante",
  summary: "Pone el esqueleto en la pose de una animación en un instante (interpolada entre sus claves). Sirve para mirarla con look o render, o para partir de ella y ajustar una clave.",
  params: {
    target: S.ref("Esqueleto."),
    clip: S.str("Animación."),
    time: S.num("Instante en segundos.", { min: 0 }),
  },
  examples: [{ target: "esqueleto", clip: "andar", time: 0.25 }],
  run(tx, p) {
    const rigObj = rigObject(tx, p.target)
    const clip = clipOf(rigObj, p.clip)
    if (!clip.keys.length) throw new KultureError("no_effect", `«${p.clip}» no tiene ninguna clave todavía.`, { hint: "Posa el esqueleto con rig.pose y ponla con anim.key.", example: { op: "anim.key", target: rigObj.id, clip: p.clip, time: 0 } })
    const pose = cleanPose(playPose(rigObj.rig, clip, p.time))
    tx.update(rigObj.id, { rig: { ...rigObj.rig, pose } })
    for (const [id, said] of Object.entries(sampleMorphs(clip, p.time))) {
      const m = tx.objects.get(id)?.morphs
      if (m) tx.update(id, { morphs: { ...m, on: onFrom(m, said) } })
    }
    tx.focus(rigObj.id)
    return { id: rigObj.id, clip: p.clip, time: p.time, posed: Object.keys(pose).length }
  },
})

/** Para las consultas: matriz del mundo del esqueleto y los huesos con la pose dada. */
export function rigWorldBones(W: Mat4, rig: RigDef, pose: Pose = rig.pose) {
  const posed = evalPose(rig.bones, pose)
  return rig.bones.map((b, i) => ({ name: b.name, parent: b.parent, head: m4.point(W, posed.head[i]), tail: m4.point(W, posed.tail[i]) }))
}
