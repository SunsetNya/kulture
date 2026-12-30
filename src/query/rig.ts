// Consultas de esqueletos: dónde está cada hueso, qué poses y animaciones hay, y cómo de bien está vinculada una
// malla. La calidad del vínculo se mide en números, como lo haría quien prueba un personaje: se dobla cada
// articulación 60° y se mira cuánto se estira o se aplasta la malla y si alguna cara se da la vuelta (un pliegue).

import { type Vec3, type Mat4, m4, rv, r3 } from "../math/vec.ts"
import { flexed, type State, type Obj, getObject, getMeshObject, worldMatrix, restMesh } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Skin, evalPose, skinMatrices, vertexMatrices, qaxis, boneLength } from "../rig/rig.ts"
import { isRestBone, skinnedBy } from "../rig/bind.ts"

const r1 = (n: number) => Math.round(n * 10) / 10

/** El esqueleto pedido; si no se dice y solo hay uno, ese. */
export function findRig(state: State, id: unknown): Obj & { rig: NonNullable<Obj["rig"]> } {
  const rigs = [...state.objects.values()].filter((o) => o.kind === "rig" && o.rig)
  if (id === undefined) {
    if (rigs.length === 1) return rigs[0] as Obj & { rig: NonNullable<Obj["rig"]> }
    throw new KultureError("bad_params", rigs.length ? "Hay varios esqueletos: di cuál con `id`." : "No hay ningún esqueleto en la escena.", {
      hint: rigs.length ? `Esqueletos: ${rigs.map((r) => r.id).join(", ")}.` : "Créalo con rig.create { template: 'biped', fit: 'cuerpo', bind: ['cuerpo'] }.",
    })
  }
  const o = getObject(state, String(id))
  if (o.kind !== "rig" || !o.rig)
    throw new KultureError("wrong_kind", `"${o.id}" no es un esqueleto (es ${o.kind}).`, { hint: rigs.length ? `Esqueletos: ${rigs.map((r) => r.id).join(", ")}.` : "No hay ningún esqueleto en la escena." })
  return o as Obj & { rig: NonNullable<Obj["rig"]> }
}

/** ask { what: "rig" }: huesos con su posición actual en el mundo, cuánto está girado cada uno, poses, animaciones y mallas. */
export function askRig(state: State, q: Record<string, any>) {
  const o = findRig(state, q.id ?? q.object ?? q.rig)
  const rig = o.rig
  const W = worldMatrix(state, o)
  const posed = evalPose(rig.bones, rig.pose)
  const only: string[] | null = q.bones ? (Array.isArray(q.bones) ? q.bones.map(String) : [String(q.bones)]) : null
  if (only)
    for (const b of only)
      if (!posed.index.has(b)) {
        const names = rig.bones.map((x) => x.name)
        throw new KultureError("not_found", `«${o.id}» no tiene ningún hueso "${b}".`, { path: "bones", hint: `Huesos: ${names.join(", ")}.${suggest(b, names)}` })
      }
  const bones = rig.bones
    .filter((b) => !only || only.includes(b.name))
    .map((b) => {
      const i = posed.index.get(b.name)!
      const head = m4.point(W, posed.head[i]), tail = m4.point(W, posed.tail[i])
      const d = [tail[0] - head[0], tail[1] - head[1], tail[2] - head[2]]
      const l = Math.hypot(d[0], d[1], d[2]) || 1
      const p = rig.pose[b.name]
      const posedInfo = p && !isRestBone(p)
        ? {
            pose: {
              ...(p.q ? { rotated: r1((2 * Math.acos(Math.min(1, Math.abs(p.q[3]))) * 180) / Math.PI) } : {}),
              ...(p.t ? { moved: r3(Math.hypot(p.t[0], p.t[1], p.t[2])) } : {}),
              ...(p.s !== undefined && p.s !== 1 ? { scale: r3(p.s) } : {}),
            },
          }
        : {}
      const l0 = rig.limits?.[b.name], world = (v: Vec3) => m4.dir(W, v), size = (v: Vec3) => Math.hypot(v[0], v[1], v[2]) || 1, unit = (v: Vec3) => { const w = world(v), n = size(w); return w.map((x) => Math.round((x / n) * 100) / 100 + 0) }
      const limit = l0 ? { limit: { ...(l0.hinge ? { hinge: unit(l0.hinge) } : {}), ...(l0.range ? { range: l0.range } : {}), ...(l0.cone !== undefined ? { cone: l0.cone } : {}), ...(l0.around ? { around: unit(l0.around) } : {}), ...(l0.twist ? { twist: l0.twist } : {}) } } : {}
      return { name: b.name, parent: b.parent, head: rv(head), tail: rv(tail), points: d.map((x) => Math.round((x / l) * 100) / 100), length: r3(boneLength(b) * posed.scale[i]), ...(b.rigid ? { rigid: true } : {}), ...posedInfo, ...limit }
    })
  return {
    id: o.id,
    origin: rv(m4.point(W, [0, 0, 0])),
    bones,
    posed: Object.keys(rig.pose).length,
    poses: Object.fromEntries(Object.entries(rig.poses).map(([k, v]) => [k, Object.keys(v).length])),
    clips: Object.entries(rig.clips).map(([name, c]) => ({ name, duration: c.duration, loop: c.loop, keys: c.keys.map((k) => r3(k.t)), ...(c.keys.some((k) => k.pins?.length) ? { pinned: c.keys.flatMap((k, i) => (k.pins ?? []).map((bone) => ({ bone, from: r3(k.t), to: r3(c.keys[i + 1]?.t ?? c.duration) }))) } : {}) })),
    meshes: skinnedBy(state, o.id).map((m) => ({ id: m.id, mode: m.skin!.mode, verts: m.skin!.n, ...(m.skin!.bone ? { bone: m.skin!.bone } : {}), ...(m.skin!.mats ? { posed: true } : {}) })),
    note: "head = donde gira el hueso; tail = su punta; points = dirección unitaria; pose.rotated = grados girados respecto al reposo; limit = hasta dónde gira (rig.limits).",
  }
}

function segDist(p: Vec3, a: readonly number[], b: readonly number[]): number {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
  const l2 = ux * ux + uy * uy + uz * uz
  let t = l2 > 1e-18 ? ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy + (p[2] - a[2]) * uz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(p[0] - a[0] - ux * t, p[1] - a[1] - uy * t, p[2] - a[2] - uz * t)
}

/** ask { what: "skin", object }: qué mueve cada hueso y qué pasa al doblar cada articulación. */
export function askSkin(state: State, q: Record<string, any>) {
  const o = getMeshObject(state, String(q.object ?? q.id))
  const sk = o.skin
  if (!sk)
    throw new KultureError("no_effect", `«${o.id}» no está vinculada a ningún esqueleto.`, { hint: "Vincúlala con rig.bind.", example: { op: "rig.bind", target: o.id, rig: "esqueleto" } })
  const rigObj = state.objects.get(sk.rig)
  if (!rigObj?.rig) throw new KultureError("not_found", `El esqueleto «${sk.rig}» de «${o.id}» ya no existe.`)
  const bones = rigObj.rig.bones
  const mesh = restMesh(o)
  const B = sk.bind as Mat4
  const world = worldMatrix(state, o)
  const unit = Math.cbrt(Math.abs(m4.det3(worldMatrix(state, rigObj)))) || 1
  const nb = bones.length, nv = Math.min(sk.n, mesh.nv)
  // Por hueso: vértices de los que es el principal y a qué distancia quedan
  const dists: number[][] = bones.map(() => [])
  let shared = 0
  for (let v = 0; v < nv; v++) {
    const bi = sk.idx[v * 4]
    if (!(sk.w[v * 4] > 0)) continue
    if (sk.w[v * 4 + 1] > 0.1) shared++
    const p = m4.point(B, mesh.vert(v))
    dists[bi]?.push(segDist(p, bones[bi].head, bones[bi].tail) * unit)
  }
  const influence = bones.map((b, i) => {
    const d = dists[i].slice().sort((x, y) => x - y)
    if (!d.length) return { bone: b.name, verts: 0 }
    const med = d[Math.floor(d.length / 2)]
    const far = d.filter((x) => x > Math.max(2.5 * med, 0.02)).length
    return { bone: b.name, verts: d.length, medianDistance: r3(med), maxDistance: r3(d[d.length - 1]), ...(far ? { far } : {}) }
  })
  // Prueba de doblado: cada hueso con padre se gira 60° sobre su eje X local
  const edges = [...mesh.edges().keys()].map((k) => mesh.edgeFromKey(k))
  const restLen = edges.map(([a, b]) => Math.hypot(mesh.P[a * 3] - mesh.P[b * 3], mesh.P[a * 3 + 1] - mesh.P[b * 3 + 1], mesh.P[a * 3 + 2] - mesh.P[b * 3 + 2]))
  // Las aristas diminutas (en un pliegue, entre dos piezas fundidas) darían cocientes enormes sin que se vea nada:
  // ninguna cuenta como más corta que media arista típica
  const sorted = restLen.slice().sort((x, y) => x - y)
  const floor = 0.5 * (sorted[Math.floor(sorted.length / 2)] ?? 0)
  const faceNormal = (P: ArrayLike<number>, f: number): Vec3 => {
    const vs = mesh.face(f)
    let nx = 0, ny = 0, nz = 0
    for (let k = 0; k < vs.length; k++) {
      const a = vs[k] * 3, b = vs[(k + 1) % vs.length] * 3
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2])
      ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b])
      nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1])
    }
    return [nx, ny, nz]
  }
  const restNormals = Array.from({ length: mesh.nf }, (_, f) => faceNormal(mesh.P, f))
  const bend = []
  const limit = q.bones ? (Array.isArray(q.bones) ? q.bones.map(String) : [String(q.bones)]) : null
  if (nv === mesh.nv && mesh.nf <= 200_000)
    for (let bi = 0; bi < nb; bi++) {
      const b = bones[bi]
      if (b.parent === null || !dists[bi].length || (limit && !limit.includes(b.name))) continue
      const mats = skinMatrices(bones, { [b.name]: { q: qaxis([1, 0, 0], 60) } })
      const L = vertexMatrices(flexed({ ...o, skin: { ...sk, mats } as Skin })!)
      const P = new Float64Array(nv * 3)
      for (let v = 0; v < nv; v++) {
        const x = mesh.P[v * 3], y = mesh.P[v * 3 + 1], z = mesh.P[v * 3 + 2], k = v * 12
        P[v * 3] = L[k] * x + L[k + 3] * y + L[k + 6] * z + L[k + 9]
        P[v * 3 + 1] = L[k + 1] * x + L[k + 4] * y + L[k + 7] * z + L[k + 10]
        P[v * 3 + 2] = L[k + 2] * x + L[k + 5] * y + L[k + 8] * z + L[k + 11]
      }
      let worst = 1, best = 1, at = -1
      edges.forEach(([a, c], e) => {
        if (restLen[e] < 1e-9) return
        const now = Math.hypot(P[a * 3] - P[c * 3], P[a * 3 + 1] - P[c * 3 + 1], P[a * 3 + 2] - P[c * 3 + 2])
        const r = 1 + (now - restLen[e]) / Math.max(restLen[e], floor)
        if (r > worst) {
          worst = r
          at = a
        }
        if (r < best) best = r
      })
      let flipped = 0
      for (let f = 0; f < mesh.nf; f++) {
        const n0 = restNormals[f], n1 = faceNormal(P, f)
        if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0) flipped++
      }
      bend.push({
        bone: b.name,
        stretch: Math.round((worst - 1) * 100),
        squash: Math.round((1 - best) * 100),
        ...(flipped ? { flipped } : {}),
        ...(at >= 0 ? { at: rv(m4.point(world, mesh.vert(at))) } : {}),
      })
    }
  bend.sort((a, b) => (b.flipped ?? 0) - (a.flipped ?? 0) || b.stretch + b.squash - (a.stretch + a.squash))
  const idle = influence.filter((x) => !x.verts).map((x) => x.bone)
  const warnings: string[] = []
  if (idle.length && sk.mode === "auto") warnings.push(`No mueven ningún vértice como hueso principal: ${idle.join(", ")}.`)
  for (const x of influence) if ("far" in x && x.far) warnings.push(`«${x.bone}» mueve ${x.far} vértices muy lejos de él: puede que arrastre parte de otra pieza (mira look con bones: "names").`)
  for (const x of bend)
    if (x.stretch > 400) warnings.push(`Al doblar «${x.bone}» 60°, una arista se estira un ${x.stretch} % cerca de ${JSON.stringify(x.at)}: hay un escalón entre huesos. Suaviza más (rig.bind { smooth: 4 }) o revisa dónde está la articulación (look { bones: "names" }).`)
  return {
    object: o.id,
    rig: sk.rig,
    mode: sk.mode,
    verts: sk.n,
    ...(sk.bone ? { bone: sk.bone } : {}),
    ...(sk.mats ? { posed: true } : {}),
    shared: `${Math.round((shared / Math.max(1, nv)) * 100)} %`,
    influence: influence.filter((x) => x.verts).sort((a, b) => b.verts - a.verts),
    ...(idle.length ? { idle } : {}),
    ...(bend.length ? { bend: bend.slice(0, q.bones ? bend.length : 10) } : {}),
    note: "shared = vértices que reparten peso entre dos huesos (sin ellos, las articulaciones doblan a escalones). bend: cada articulación girada 60°; stretch/squash = cuánto se estira o se acorta la arista que más cambia (%); flipped = caras que se pliegan (en la parte de dentro de un doblez es normal en piezas gruesas; en un codo o una rodilla delgados indica la articulación mal colocada).",
    ...(warnings.length ? { warnings } : {}),
  }
}
