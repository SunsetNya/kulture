// Formas clave: gestos de una cara, músculos que se hinchan, correcciones de un codo. Se esculpen con las mismas
// operaciones que la malla, sin tocar la forma neutra; se mezclan por peso, se animan y viajan en el GLB.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { S } from "../core/schema.ts"
import { defineOp, runOp, type Tx } from "../core/ops.ts"
import { type Obj, hasMorphs, worldMatrix } from "../core/doc.ts"
import { type Drive, type Morph, type Morphs, carryMorphs, cleanOn, morphBetween, morphed } from "../core/morph.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { otherSide } from "./rig.ts"

type MeshObj = Obj & { mesh: PolyMesh }
/** Las que mueven vértices sin cambiar las caras. */
const SHAPERS = ["sculpt.grab", "sculpt.stroke", "mesh.transform", "mesh.deform", "mesh.smooth"]
const EXAMPLE = { op: "morph.make", target: "cabeza", morph: "sonrisa", ops: [{ op: "sculpt.grab", from: [0.03, -0.11, 1.62], to: [0.036, -0.105, 1.632], radius: 0.02, symmetry: "x" }] }

const none: Morphs["keys"] = {}
const keysOf = (o: MeshObj): Morphs["keys"] => (hasMorphs(o) ? o.morphs!.keys : none)

function keyOf(o: MeshObj, name: string, path = "morph"): Morph {
  const keys = keysOf(o), names = Object.keys(keys)
  if (!keys[name]) throw new KultureError("not_found", `"${o.id}" no tiene ninguna forma clave "${name}".`, { path, hint: names.length ? `Tiene: ${names.join(", ")}.${suggest(name, names)}` : "Créala con morph.make.", example: { ...EXAMPLE, target: o.id, morph: name } })
  return keys[name]
}

/** Guarda las formas de un objeto; sin ninguna, queda como si nunca las hubiera tenido. */
function put(tx: Tx, o: MeshObj, keys: Morphs["keys"], on: Morphs["on"]): void {
  tx.update(o.id, { morphs: Object.keys(keys).length ? { mesh: o.mesh, keys, on: cleanOn(keys, on) } : undefined })
}

/** Lo que conviene saber de una forma: cuánto mueve, dónde, y si alguna cara queda del revés. */
function report(tx: Tx, o: MeshObj, name: string) {
  const key = tx.meshObj(o.id).morphs!.keys[name], W = worldMatrix(tx.state, o), full = morphed(o.mesh, { keys: { [name]: key }, on: { [name]: 1 } })
  let max = 0
  const sum: Vec3 = [0, 0, 0]
  key.at.forEach((v, i) => {
    max = Math.max(max, v3.len(m4.dir(W, [key.d[i * 3], key.d[i * 3 + 1], key.d[i * 3 + 2]])))
    for (let c = 0; c < 3; c++) sum[c] += full.P[v * 3 + c] / key.at.length
  })
  if (key.at.length) tx.focus(m4.point(W, sum))
  const A = o.mesh.faceNormals(), B = full.faceNormals()
  let turned = 0
  for (let f = 0; f < o.mesh.nf; f++) if (A[f * 3] * B[f * 3] + A[f * 3 + 1] * B[f * 3 + 1] + A[f * 3 + 2] * B[f * 3 + 2] < -0.2) turned++
  if (turned) tx.warnings.push(`«${name}» al 100 % deja ${turned} ${turned === 1 ? "cara" : "caras"} del revés: mueve menos, o con un radio mayor. morph.edit { scale: 0.7 } la suaviza entera.`)
  return { verts: key.at.length, of: o.mesh.nv, maxMove: r3(max) }
}

const sameFaces = (a: PolyMesh, b: PolyMesh): boolean => a.FV === b.FV || (a.nv === b.nv && a.FV.length === b.FV.length && a.FV.every((v, i) => v === b.FV[i]))

defineOp({
  name: "morph.make",
  label: "Esculpir forma clave",
  summary:
    "Crea o sigue esculpiendo una forma clave: un gesto (sonrisa, párpados cerrados, una vocal), un músculo que se hincha. `ops` son las operaciones de siempre (sculpt.grab, sculpt.stroke, mesh.transform, mesh.deform, mesh.smooth) sin `target`: mueven esa forma y la malla neutra no cambia. Repetirla sigue donde estaba; `reset: true`, de cero. `from` la toma de otra malla con las mismas caras (una copia ya esculpida). Queda puesta con `weight` para que la veas. Se mezclan con morph.set y se animan con anim.key.",
  params: {
    target: S.ref("Objeto de malla."),
    morph: S.str("Nombre de la forma. Acabado en .l o .r si es de un solo lado."),
    ops: S.any("Lista de operaciones que solo mueven vértices, sin `target`.", { optional: true }),
    from: S.ref("Otra malla con las mismas caras: la forma es la diferencia entre las dos.", { optional: true }),
    reset: S.bool("Empezar de cero aunque ya exista.", { default: false }),
    weight: S.num("Cuánto queda puesta (1 = del todo).", { default: 1, min: -1, max: 2 }),
  },
  examples: [
    { target: EXAMPLE.target, morph: EXAMPLE.morph, ops: EXAMPLE.ops },
    { target: "cabeza", morph: "sorpresa", from: "cabeza.copia" },
  ],
  run(tx, p) {
    const o = tx.meshObj(p.target), name = p.morph as string, old = p.reset ? undefined : keysOf(o)[name]
    if (o.clay) throw new KultureError("clay_locked", `"${o.id}" todavía es arcilla: su malla se rehace cada vez.`, { hint: "clay.bake la convierte en malla.", example: { op: "clay.bake", target: o.id } })
    if (!!p.ops === !!p.from) throw new KultureError("bad_params", "Di cómo es la forma: `ops` (esculpirla) o `from` (otra malla con las mismas caras).", { path: "ops", example: { ...EXAMPLE, target: o.id, morph: name } })
    let end: PolyMesh
    if (p.from) {
      const src = tx.meshObj(p.from)
      if (src.id === o.id) throw new KultureError("bad_params", "`from` tiene que ser otra malla.", { path: "from" })
      if (!sameFaces(o.mesh, src.mesh)) throw new KultureError("bad_params", `"${src.id}" (${src.mesh.nv} vértices) no tiene las mismas caras que "${o.id}" (${o.mesh.nv}).`, { path: "from", hint: "Duplica la malla con object.duplicate y en la copia mueve solo vértices (esculpir, transformar caras). Dos pelos de hair.create salen con las mismas caras si llevan los mismos `segments`, mechones, `strands` y `seed`." })
      end = src.mesh
    } else {
      if (!Array.isArray(p.ops) || !p.ops.length || p.ops.some((x: unknown) => !x || typeof x !== "object")) throw new KultureError("bad_params", "`ops` es una lista de operaciones.", { path: "ops", example: { ...EXAMPLE, target: o.id, morph: name } })
      // Se esculpe sobre la neutra con solo esta forma puesta, y sin esqueleto: los pesos no tienen que cambiar
      const start = old ? morphed(o.mesh, { keys: { [name]: old }, on: { [name]: 1 } }) : o.mesh
      tx.update(o.id, { mesh: start, morphs: undefined, skin: undefined })
      p.ops.forEach((raw: Record<string, unknown>, i: number) => {
        const path = `ops[${i}]`
        if (!SHAPERS.includes(raw.op as string)) throw new KultureError("bad_params", `${path}: "${raw.op}" no vale para una forma clave.`, { path: `${path}.op`, hint: `Valen las que mueven vértices sin cambiar las caras: ${SHAPERS.join(", ")}.${suggest(String(raw.op), SHAPERS)}` })
        if (raw.target !== undefined && raw.target !== p.target && raw.target !== o.id) throw new KultureError("bad_params", `${path}: trabaja sobre "${o.id}"; no lleva \`target\`.`, { path: `${path}.target` })
        runOp(tx, tx.state, { ...raw, target: o.id }, path, new Set([o.id]))
        if (!sameFaces(tx.meshObj(o.id).mesh, o.mesh)) throw new KultureError("bad_params", `${path}: ${raw.op} ha cambiado las caras de "${o.id}", y todas las formas tienen que compartirlas.`, { path, hint: "Cambia primero la malla neutra y después esculpe la forma." })
      })
      end = tx.meshObj(o.id).mesh
    }
    const made = morphBetween(o.mesh, end)
    if (!made.at.length) throw new KultureError("no_effect", `«${name}» no mueve nada: es igual que la forma neutra.`)
    tx.update(o.id, { mesh: o.mesh, skin: o.skin, uv: o.uv, sheets: o.sheets, pattern: o.pattern })
    const drive = keysOf(o)[name]?.drive
    put(tx, o, { ...keysOf(o), [name]: { ...made, ...(drive ? { drive } : {}) } }, { ...o.morphs?.on, [name]: p.weight })
    if (made.at.length < 12) tx.warnings.push(`«${name}» solo mueve ${made.at.length} vértices: la malla es gruesa para ese gesto. Afínala antes (mesh.subdivide, mesh.refine).`)
    return { id: o.id, morph: name, ...report(tx, o, name), morphs: Object.keys(tx.obj(o.id).morphs!.keys) }
  },
})

defineOp({
  name: "morph.set",
  label: "Poner gesto",
  summary: "Mezcla las formas clave de una malla: { sonrisa: 0.6, \"guiño.l\": 1 }. 0 la quita, 1 la pone entera; hasta 2 la exagera y en negativo la invierte. Las que no se nombran se quedan como estaban; con `reset`, a 0. Para animarlas, anim.key guarda los pesos con la pose.",
  params: {
    target: S.ref("Objeto de malla con formas clave."),
    weights: S.any("{ forma: peso }.", { optional: true }),
    reset: S.bool("Las demás, a 0.", { default: false }),
  },
  examples: [{ target: "cabeza", weights: { sonrisa: 0.6, parpadeo: 1 } }, { target: "cabeza", reset: true }],
  run(tx, p) {
    const o = tx.meshObj(p.target), keys = keysOf(o), on: { [k: string]: number } = {}
    if (!Object.keys(keys).length) throw new KultureError("not_found", `"${o.id}" no tiene formas clave.`, { hint: "Créalas con morph.make.", example: { ...EXAMPLE, target: o.id } })
    if (!p.weights && !p.reset) throw new KultureError("bad_params", "Falta `weights` (o `reset: true`).", { path: "weights", example: { op: "morph.set", target: o.id, weights: { [Object.keys(keys)[0]]: 1 } } })
    if (p.weights !== undefined && (typeof p.weights !== "object" || Array.isArray(p.weights))) throw new KultureError("bad_params", "`weights` es un objeto { forma: peso }.", { path: "weights", example: { weights: { [Object.keys(keys)[0]]: 1 } } })
    for (const [k, w] of Object.entries(o.morphs!.on)) if (!p.reset || keys[k]?.drive) on[k] = w
    for (const [k, w] of Object.entries((p.weights ?? {}) as Record<string, unknown>)) {
      const key = keyOf(o, k, `weights.${k}`)
      if (typeof w !== "number" || !(w >= -1 && w <= 2)) throw new KultureError("bad_params", `weights.${k} va de -1 a 2 (1 = entera).`, { path: `weights.${k}`, received: w, example: { weights: { [k]: 1 } } })
      if (key.drive) throw new KultureError("bad_params", `«${k}» la mueve el hueso «${key.drive.bone}» al doblarse: no se pone a mano.`, { path: `weights.${k}`, hint: "Dobla el hueso con rig.pose, o suéltala con morph.edit { drive: false }." })
      on[k] = w
    }
    put(tx, o, keys, on)
    tx.focus(o.id)
    return { id: o.id, morphs: Object.fromEntries(Object.keys(keys).map((k) => [k, on[k] ?? 0])) }
  },
})

defineOp({
  name: "morph.edit",
  label: "Editar forma clave",
  summary:
    "Cambia una forma clave ya hecha. `split` saca de un gesto simétrico sus dos lados, nombre.l y nombre.r (del parpadeo, dos guiños); `mirror` hace la del otro lado a partir de una .l o .r; `scale` la hace más o menos marcada; `drive` la ata a un hueso: se pone sola al doblarlo entre `from` y `to` grados (el bíceps que se hincha, el codo que no se aplasta); `rename`, `remove`.",
  params: {
    target: S.ref("Objeto de malla con formas clave."),
    morph: S.str("Forma."),
    split: S.bool("Partirla en sus lados .l (X positivo) y .r, con un paso suave en el centro.", { default: false }),
    mirror: S.bool("Hacer la del otro lado (de .l a .r o al revés).", { default: false }),
    scale: S.num("Multiplicar lo que mueve.", { optional: true, min: -5, max: 5 }),
    drive: S.any("{ bone, from, to }: 0 con el hueso doblado `from` grados desde su reposo y 1 con `to`. false, la suelta.", { optional: true }),
    rename: S.str("Nombre nuevo.", { optional: true }),
    remove: S.bool("Borrarla.", { default: false }),
  },
  examples: [
    { target: "cabeza", morph: "parpadeo", split: true },
    { target: "cuerpo", morph: "biceps.l", drive: { bone: "antebrazo.l", from: 20, to: 120 } },
  ],
  run(tx, p) {
    const o = tx.meshObj(p.target), name = p.morph as string, key = keyOf(o, name), keys: { [k: string]: Morph } = { ...keysOf(o) }, on: { [k: string]: number } = { ...o.morphs!.on }
    if (!p.split && !p.mirror && !p.remove && p.scale === undefined && p.drive === undefined && !p.rename) throw new KultureError("bad_params", "Di qué cambiar: split, mirror, scale, drive, rename o remove.", { example: { op: "morph.edit", target: o.id, morph: name, split: true } })
    const made: string[] = [], fresh = (k: string, path: string) => {
      if (keys[k] && k !== name) throw new KultureError("duplicate", `"${o.id}" ya tiene una forma «${k}».`, { path, hint: "Bórrala antes (remove) o usa otro nombre." })
    }
    const box = o.mesh.bbox(), wide = box.max[0] - box.min[0], mid = (box.max[0] + box.min[0]) / 2, axis = Math.abs(mid) < 0.05 * wide ? 0 : mid
    if (p.remove) {
      delete keys[name]
      delete on[name]
      put(tx, o, keys, on)
      tx.focus(o.id)
      return { id: o.id, removed: name, morphs: Object.keys(keys) }
    }
    if (p.scale !== undefined) keys[name] = { ...key, d: key.d.map((v) => v * p.scale) }
    const now = keys[name]
    if (p.split) {
      const xs = Array.from(now.at, (v) => o.mesh.P[v * 3] - axis), soft = Math.max(1e-6, 0.1 * Math.max(...xs.map(Math.abs)))
      if (!xs.some((x) => x > soft) || !xs.some((x) => x < -soft)) throw new KultureError("no_effect", `«${name}» solo mueve un lado: no hay nada que partir.`, { path: "split", hint: "mirror hace el otro lado a partir de una forma .l o .r." })
      for (const [side, s] of [[".l", 1], [".r", -1]] as const) {
        const part: { at: number[]; d: number[] } = { at: [], d: [] }
        fresh(name + side, "split")
        now.at.forEach((v, i) => {
          const u = Math.max(0, Math.min(1, 0.5 + (s * xs[i]) / (2 * soft))), w = u * u * (3 - 2 * u)
          if (w > 0) part.at.push(v), part.d.push(now.d[i * 3] * w, now.d[i * 3 + 1] * w, now.d[i * 3 + 2] * w)
        })
        keys[name + side] = part
        made.push(name + side)
      }
    }
    if (p.mirror) {
      const to = otherSide(name)
      if (!to) throw new KultureError("bad_params", `«${name}» no es de un lado: su nombre no acaba en .l ni en .r.`, { path: "mirror", hint: "Renómbrala con rename, por ejemplo a guiño.l." })
      fresh(to, "mirror")
      const other = carryMorphs(o.mesh, { [to]: now }, o.mesh, (v) => [2 * axis - v[0], v[1], v[2]])[to], bone = now.drive && otherSide(now.drive.bone)
      if (!other.at.length) throw new KultureError("no_effect", `Al otro lado de «${name}» no hay malla que mover.`, { path: "mirror" })
      keys[to] = { at: other.at, d: other.d.map((v, i) => (i % 3 ? v : -v)), ...(now.drive && bone ? { drive: { ...now.drive, bone } } : {}) }
      made.push(to)
    }
    if (p.drive !== undefined) {
      const { drive: _old, ...free } = keys[name]
      keys[name] = p.drive === false || p.drive === null ? free : { ...free, drive: driveOf(tx, o, p.drive) }
      if (keys[name].drive) delete on[name]
    }
    let last = name
    if (p.rename && p.rename !== name) {
      last = p.rename as string
      fresh(last, "rename")
      // En su sitio de la lista
      const entries = Object.entries(keys).map(([k, m]) => [k === name ? last : k, m] as const)
      for (const k of Object.keys(keys)) delete keys[k]
      Object.assign(keys, Object.fromEntries(entries))
      if (on[name]) (on[last] = on[name]), delete on[name]
      for (const r of [...tx.objects.values()]) {
        if (!r.rig || !Object.values(r.rig.clips).some((c) => c.keys.some((k) => k.morphs?.[o.id]?.[name] !== undefined))) continue
        const clips = Object.fromEntries(Object.entries(r.rig.clips).map(([n, c]) => [n, { ...c, keys: c.keys.map((k) => {
          const mine = k.morphs?.[o.id]
          return mine ? { ...k, morphs: { ...k.morphs, [o.id]: Object.fromEntries(Object.entries(mine).map(([m, w]) => [m === name ? last : m, w])) } } : k
        }) }]))
        tx.update(r.id, { rig: { ...r.rig, clips } })
      }
    }
    put(tx, o, keys, on)
    return { id: o.id, morph: last, ...(made.length ? { made } : {}), ...report(tx, o, last), ...(keys[last].drive ? { drive: keys[last].drive } : {}), morphs: Object.keys(keys) }
  },
})

/** Un hueso que manda sobre una forma, comprobado. */
function driveOf(tx: Tx, o: MeshObj, raw: unknown): Drive {
  const example = { drive: { bone: "antebrazo.l", from: 20, to: 120 } }, rig = o.skin && tx.objects.get(o.skin.rig)?.rig
  if (!rig) throw new KultureError("bad_params", `"${o.id}" no está vinculada a ningún esqueleto: no hay hueso que la mueva.`, { path: "drive", hint: "Vincúlala antes con rig.bind." })
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new KultureError("bad_params", "`drive` es { bone, from, to }, o false para soltarla.", { path: "drive", example })
  const { bone, from = 0, to = 90, ...other } = raw as Record<string, unknown>, names = rig.bones.map((b) => b.name)
  if (Object.keys(other).length) throw new KultureError("bad_params", `drive lleva bone, from y to; "${Object.keys(other)[0]}" no.`, { path: `drive.${Object.keys(other)[0]}`, example })
  if (typeof bone !== "string" || !names.includes(bone)) throw new KultureError("not_found", `El esqueleto no tiene ningún hueso "${bone}".`, { path: "drive.bone", hint: `Huesos: ${names.join(", ")}.${suggest(String(bone), names)}` })
  if (typeof from !== "number" || typeof to !== "number" || !(from >= 0 && to <= 180 && to > from)) throw new KultureError("bad_params", "drive.from y drive.to son grados doblados desde el reposo, de 0 a 180, y `to` es mayor.", { path: "drive", received: { from, to }, example })
  return { bone, from, to }
}
