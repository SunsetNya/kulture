// Qué se mueve con el obturador abierto, y cómo. Se mira la escena en varios momentos, de que se abre a que se cierra, y se
// apunta dónde está cada cosa que cambia; lo que no cambia ni se toca. Se ejecuta en el hilo principal: lo que sale de aquí
// (Motion, en types.ts) lo recorren los dos trazadores.
//
// Lo que se mueve entero va como copia, con una postura por momento: así un giro es un giro. Lo que cambia de forma (un
// personaje) va triángulo a triángulo, con los momentos que hagan falta para que ir recto de uno a otro no se note.

import { type Box, type Mat4, type Vec3, boxGrow, boxSize, emptyBox, m4, v3 } from "../math/vec.ts"
import { extreme } from "../mesh/extremes.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import { type Obj, type State, evaluatedMesh, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { type Eye, leveled, orthoHalf } from "../core/eye.ts"
import { lensTangents } from "../core/scene.ts"
import { heldAs } from "../core/time.ts"
import { type Quat, qconj, qfromAxes, qmul, qrot, qslerp } from "../rig/rig.ts"
import { LIGHT_STRIDE, packLights } from "./lights.ts"
import type { Forest } from "./bvh.ts"
import { plainTriangles, some } from "./flesh.ts"
import { type BVH, type LightInput, type Motion, type PackedScene, CAMERA_STRIDE, POSE_STRIDE } from "./types.ts"

/**
 * La escena cuando se abre el obturador y cuando se cierra. `at(u)`: cómo está entre medias (u de 0 a 1). Sin él, cada cosa va
 * recta de un sitio al otro y gira por el camino corto.
 */
export type Shutter = { from: State; to: State; at?: (u: number) => State; /** Desde dónde se mira en cada instante, si no es por una cámara de la escena. */ eye?: (u: number) => Eye }

/** Momentos en que se mira lo que se mueve. Entre dos seguidos nada puede dar más de media vuelta. */
export const KEYS = 17
const LAST = KEYS - 1

/** Una matriz como sitio · giro · estirón (triangular; t22, t00, t01, t02, t11, t12). El reflejo, si lo hay, queda en el estirón. */
type Parts = { c: Vec3; q: Quat; t: number[] }
function split(m: Mat4): Parts {
  const a: Vec3 = [m[0], m[1], m[2]], b: Vec3 = [m[4], m[5], m[6]], c: Vec3 = [m[8], m[9], m[10]]
  const x = v3.norm(a), d = v3.dot(b, x), y = v3.norm(v3.sub(b, v3.scale(x, d))), z = v3.cross(x, y)
  return { c: [m[12], m[13], m[14]], q: qfromAxes(x, y, z), t: [v3.dot(z, c), v3.len(a), d, v3.dot(x, c), v3.dot(y, b), v3.dot(y, c)] }
}
function between(a: Parts, b: Parts, s: number): Mat4 {
  const q = qslerp(a.q, b.q, s), x = qrot(q, [1, 0, 0]), y = qrot(q, [0, 1, 0]), z = qrot(q, [0, 0, 1]), [t22, t00, t01, t02, t11, t12] = a.t.map((v, i) => v + s * (b.t[i] - v)), c = v3.add(a.c, v3.scale(v3.sub(b.c, a.c), s))
  const k = [0, 1, 2]
  return [...k.map((i) => x[i] * t00), 0, ...k.map((i) => x[i] * t01 + y[i] * t11), 0, ...k.map((i) => x[i] * t02 + y[i] * t12 + z[i] * t22), 0, ...c, 1]
}

/** ¿Está aplastada del todo? Entonces no hay camino de vuelta del mundo a la forma. */
export const flattened = (m: Mat4): boolean => !(Math.abs(m4.det3(m)) > 1e-12 * Math.max(...[0, 4, 8].map((k) => Math.hypot(m[k], m[k + 1], m[k + 2]))) ** 3)
const near = (a: ArrayLike<number>, b: ArrayLike<number>, eps: number): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > eps * (1 + Math.abs(a[i]))) return false
  return true
}
/** ¿Están en el mismo sitio las esquinas de unos triángulos y las de otros? Sin desplegarlas: con un personaje son cientos de megas para mirarlas una vez. */
function alike(a: TriBuffers, b: TriBuffers): boolean {
  if (a.corner === b.corner) return near(a.P, b.P, 1e-7)
  if (a.corner.length !== b.corner.length) return false
  const { P, corner: C } = a, { P: Q, corner: D } = b
  for (let c = 0; c < C.length; c++) for (let k = 0, i = C[c] * 3, j = D[c] * 3; k < 3; k++) if (Math.abs(P[i + k] - Q[j + k]) > 1e-7 * (1 + Math.abs(P[i + k]))) return false
  return true
}
/** ¿Tienen la misma forma? Si lo que la decide es lo mismo, no hace falta calcularla. */
function sameShape(a: Obj, b: Obj): boolean {
  if (a === b) return true
  const s = a.skin, t = b.skin, skin = s === t || (!!s && !!t && s.w === t.w && (s.mats === t.mats || (!!s.mats && !!t.mats && near(s.mats, t.mats, 1e-7))))
  if (skin && a.mesh === b.mesh && a.modifiers === b.modifiers && a.morphs === b.morphs && a.smooth === b.smooth && a.pattern === b.pattern) return true
  const p = shownTriangles(a), q = shownTriangles(b)
  return p === q || alike(p, q)
}

/** Cómo se mueve una malla: su matriz en cada momento y si además cambia de forma. */
export type Moves = { at: readonly Mat4[]; bends: boolean }

/** ¿Tienen la misma forma estos dos momentos de un objeto? Se mira en sus datos: con la malla, las formas clave y los huesos iguales, no hace falta posarlo. */
export const sameForm = (a: Obj, b: Obj): boolean => {
  if (a === b) return true
  const s = a.skin, t = b.skin
  return a.mesh === b.mesh && a.modifiers === b.modifiers && a.morphs === b.morphs && a.smooth === b.smooth && a.pattern === b.pattern && (s === t || (!!s && !!t && s.w === t.w && (s.mats === t.mats || (!!s.mats && !!t.mats && near(s.mats, t.mats, 1e-7)))))
}

/** Mira qué cambia de un momento a otro. `state`: la escena a mitad de la foto, que es la que se encuadra. */
export function watch(state: State, { from, to, at, eye }: Shutter, warnings: string[], quick = false) {
  // Las partículas, en todos los momentos las mismas que a mitad
  const motes = [...state.objects.values()].filter((o) => o.kind === "particles"), held = (s: State): State => {
    if (!motes.length) return s
    const objects = new Map(s.objects)
    for (const mid of motes) { const o = objects.get(mid.id); if (o) objects.set(o.id, heldAs(o, mid)) }
    return { ...s, objects }
  }
  if (motes.length) (from = held(from)), (to = held(to))
  const moments: (State | undefined)[] = new Array(KEYS).fill(undefined)
  moments[0] = from
  moments[LAST] = to
  const moment = (i: number): State => (moments[i] ??= held(at!(i / LAST)))
  /** Los momentos en que se busca si algo cambia: que vuelva justo a donde estaba al cerrar no quiere decir que esté quieto. */
  const looked = at ? [0, LAST / 2, LAST] : [0, LAST]
  /** ¿Son los mismos él y todo aquello de lo que cuelga? Así casi todo se descarta sin hacer una cuenta. */
  const still = (id: string): boolean => {
    for (let x: string | null | undefined = id, n = 0; x && n < 256; n++) {
      const o: Obj | undefined = from.objects.get(x)
      for (const i of looked) if (moment(i).objects.get(x) !== o) return false
      x = o?.parent
    }
    return true
  }
  /** Dónde está en cada momento; null si no se mueve del sitio o si en alguno no existe. */
  const places = (id: string): Mat4[] | null => {
    const a = from.objects.get(id), b = to.objects.get(id)
    if (!a || !b) return null
    if (at) {
      const out: Mat4[] = []
      for (let i = 0; i < KEYS; i++) {
        const o = moment(i).objects.get(id)
        if (!o) return null
        out.push(worldMatrix(moment(i), o))
      }
      return out
    }
    const m = worldMatrix(from, a), n = worldMatrix(to, b)
    if (flattened(m) || flattened(n)) return Array.from({ length: KEYS }, (_, i) => m.map((v, k) => v + (i / LAST) * (n[k] - v)))
    const p = split(m), q = split(n)
    return Array.from({ length: KEYS }, (_, i) => (i === 0 ? m : i === LAST ? n : between(p, q, i / LAST)))
  }
  const parked = (list: readonly Mat4[]): boolean => list.every((m) => near(m, list[0], 1e-9))

  let frames = 0, bending = 0
  /** Lo que se deforma, colocado en un momento. */
  const shape = (o: Obj, m: Moves, i: number): { tri: TriBuffers; world: Mat4 } => ({ tri: shownTriangles(moment(i).objects.get(o.id)!), world: m.at[i] })
  /** ¿Pasa a mitad de camino por donde dice la recta? Vale lo que no se vería ni con el objeto llenando la foto. */
  const straight = (o: Obj, m: Moves, a: number, b: number, tol: number): boolean => {
    const [p, q, r] = [a, (a + b) / 2, b].map((i) => shape(o, m, i)), n = p.tri.corner.length, step = Math.max(1, Math.floor(n / 20000))
    const go = ({ tri: { P, corner }, world: W }: { tri: TriBuffers; world: Mat4 }, c: number, k: number): number => { const v = corner[c] * 3; return W[k] * P[v] + W[4 + k] * P[v + 1] + W[8 + k] * P[v + 2] + W[12 + k] }
    for (let i = 0; i < n; i += step) {
      let d = 0
      for (let k = 0; k < 3; k++) d += (go(q, i, k) - (go(p, i, k) + go(r, i, k)) / 2) ** 2
      if (d > tol * tol) return false
    }
    return true
  }

  /** Lo mismo, con unos cientos de puntos y sin posar la malla entera. */
  const plain = (o: Obj, m: Moves, a: number, b: number, tol: number): boolean => {
    const at = (i: number): Obj => moment(i).objects.get(o.id)!, step = Math.max(1, Math.floor(plainTriangles(o).vert.length / 600)), [p, q, r] = [a, (a + b) / 2, b].map((i) => some(at(i), m.at[i], step))
    for (let i = 0; i < p.length; i += 3) if ((q[i] - (p[i] + r[i]) / 2) ** 2 + (q[i + 1] - (p[i + 1] + r[i + 1]) / 2) ** 2 + (q[i + 2] - (p[i + 2] + r[i + 2]) / 2) ** 2 > tol * tol) return false
    return true
  }

  return {
    /** Cómo se mueve una malla; null si está quieta. `tail`: va guardada con lo que se deforma, aunque ahora solo se mueva entera. */
    of(o: Obj, tail = false): Moves | null {
      if (still(o.id)) return null
      const list = places(o.id)
      if (!list) return null
      const a = from.objects.get(o.id)!, seen = looked.map((i) => moment(i).objects.get(o.id)!)
      if (seen.some((x) => !x.mesh)) return null
      const fast = quick && tail, bent = seen.some((x) => (fast ? !sameForm(a, x) : !sameShape(a, x)))
      if (!bent && parked(list)) return null
      // Aplastado (o vuelto del revés) en algún momento, no se puede volver del mundo a la forma: va triángulo a triángulo
      if (!bent && !tail && !list.some((m) => flattened(m) || m4.det3(m) < 0 !== m4.det3(list[0]) < 0)) return { at: list, bends: false }
      const m: Moves = { at: list, bends: true }, count = (fast ? plainTriangles(o) : shownTriangles(o)).triFace.length
      const same = (i: number): boolean => (fast ? plainTriangles(moment(i).objects.get(o.id)!) : shape(o, m, i).tri).triFace.length === count
      if (!looked.every(same)) {
        warnings.push(`"${o.id}" cambia de triángulos mientras el obturador está abierto: sale quieto, como está a mitad de la foto.`)
        return null
      }
      let step = LAST
      if (at) {
        const tol = 5e-4 * (fast ? v3.len(boxSize(o.mesh!.bbox())) * Math.cbrt(Math.abs(m4.det3(worldMatrix(state, o)))) : v3.len(boxSize(worldBox(state, o))))
        for (; step > 1; step /= 2) {
          let ok = true
          for (let i = 0; ok && i < LAST; i += step) ok = same(i + step / 2) && (fast ? plain : straight)(o, m, i, i + step, tol)
          if (ok) break
        }
      }
      frames = Math.max(frames, LAST / step + 1)
      bending += count
      return m
    },
    /** En cuántos momentos se guarda lo que se deforma, y cómo está en el momento k. Menos si no cabría. */
    frames(): number {
      while (frames > 2 && frames * bending > 6e6) frames = (frames + 1) / 2
      return frames
    },
    /** El objeto y su sitio en el momento k. */
    still: (o: Obj, m: Moves, k: number): { o: Obj; world: Mat4 } => { const i = (k * LAST) / (frames - 1); return { o: moment(i).objects.get(o.id)!, world: m.at[i] } },
    frame: (o: Obj, m: Moves, k: number) => shape(o, m, (k * LAST) / (frames - 1)),
    /** La cámara y las luces que se mueven. */
    scene(camId: string | null, aspect: number, lights: LightInput[]): Pick<NonNullable<PackedScene["motion"]>, "camera" | "lit" | "lights"> {
      let camera: Float64Array | undefined
      const seat = camId && !still(camId) ? places(camId) : null
      if (seat) {
        camera = new Float64Array(KEYS * CAMERA_STRIDE)
        const span = (i: number): { tanX: number; tanY: number } => {
          const c = moment(i).objects.get(camId!)!.camera!
          return c.ortho ? orthoHalf(c.ortho, aspect) : lensTangents(c.lens, aspect)
        }
        const a = span(0), b = span(LAST), c = moment(0).objects.get(camId!)!.camera!, level = !!c.upright && !c.ortho && !c.fisheye
        seat.forEach((w, i) => {
          const u = i / LAST, l = at ? span(i) : { tanX: a.tanX + u * (b.tanX - a.tanX), tanY: a.tanY + u * (b.tanY - a.tanY) }
          const own = { right: v3.norm([w[0], w[1], w[2]]), up: v3.norm([w[4], w[5], w[6]]), forward: v3.norm([-w[8], -w[9], -w[10]]) }, { right, up, forward } = level ? leveled(own) : own
          camera!.set([w[12], w[13], w[14], l.tanX, ...right, l.tanY, ...up, 0, ...forward, 0], i * CAMERA_STRIDE)
        })
      } else if (!camId && eye) {
        camera = new Float64Array(KEYS * CAMERA_STRIDE)
        for (let i = 0; i < KEYS; i++) {
          const e = eye(i / LAST)
          camera.set([...e.eye, e.tanX, ...e.right, e.tanY, ...e.up, 0, ...e.forward, 0], i * CAMERA_STRIDE)
        }
      }
      if (camera && Array.from(camera).every((v, i) => Math.abs(v - camera![i % CAMERA_STRIDE]) < 1e-9 * (1 + Math.abs(v)))) camera = undefined
      const lit: number[] = [], keys: Float64Array[] = []
      lights.forEach((l, n) => {
        const o = state.objects.get(l.id)
        if (!o?.light || still(l.id)) return
        const list = places(l.id)
        if (!list) return
        const def = (i: number) => moment(i).objects.get(l.id)?.light ?? l.def, K = new Float64Array(KEYS * LIGHT_STRIDE)
        list.forEach((matrix, i) => {
          if (at) return K.set(packLights([{ ...l, def: def(i), matrix }]), i * LIGHT_STRIDE)
          const a = packLights([{ ...l, def: def(0), matrix }]), b = packLights([{ ...l, def: def(LAST), matrix }])
          K.set(a.map((v, c) => v + (i / LAST) * (b[c] - v)), i * LIGHT_STRIDE)
        })
        if (K.every((v, i) => Math.abs(v - K[i % LIGHT_STRIDE]) < 1e-9 * (1 + Math.abs(v)))) return
        lit.push(n)
        keys.push(K)
      })
      const out = new Float64Array(keys.length * KEYS * LIGHT_STRIDE)
      keys.forEach((k, i) => out.set(k, i * KEYS * LIGHT_STRIDE))
      return { ...(camera ? { camera } : {}), lit: Int32Array.from(lit), lights: out }
    },
    /** ¿Se mueve algo que flota? El trazador lo deja quieto. */
    airMoves: (): boolean => [...state.objects.values()].some((o) => o.volume && !still(o.id)),
  }
}

/** Una copia que se mueve: su puesto en la lista de copias, dónde está en cada momento y las cajas que ocupa (min, max). */
export type Mover = { copy: number; at: readonly Mat4[]; boxes: number[][] }

/**
 * Prepara una copia que se mueve. Entre dos momentos un punto va por un arco, no por la recta: se aparta de ella como mucho
 * lo que acelera por el tiempo al cuadrado y entre ocho (giro² · distancia al eje, más lo que crece mientras gira).
 */
export function mover(copy: number, at: readonly Mat4[], o: Obj): Mover {
  const mesh = evaluatedMesh(o), P = mesh.P, b = mesh.bbox(), corner = [0, 1, 2].map((k) => Math.max(Math.abs(b.min[k]), Math.abs(b.max[k]))), parts = at.map(split)
  const size = (t: number[]): number => Math.hypot(...t) * Math.hypot(...corner)
  const out = parts.slice(1).map((q, i) => {
    const p = parts[i], turn = 2 * Math.acos(Math.min(1, Math.abs(p.q[0] * q.q[0] + p.q[1] * q.q[1] + p.q[2] * q.q[2] + p.q[3] * q.q[3])))
    return (turn * turn * Math.max(size(p.t), size(q.t))) / 8 + (turn * size(p.t.map((v, k) => q.t[k] - v))) / 4
  })
  const boxes = at.map((w, i) => {
    const lo: number[] = [], hi: number[] = [], arc = Math.max(out[i - 1] ?? 0, out[i] ?? 0)
    for (let k = 0; k < 3; k++) {
      const x = w[k], y = w[k + 4], z = w[k + 8], n = extreme(P, -x, -y, -z), m = extreme(P, x, y, z)
      const e = arc + 1e-6 * (Math.abs(w[k + 12]) + Math.abs(x) * corner[0] + Math.abs(y) * corner[1] + Math.abs(z) * corner[2])
      lo.push(x * P[n] + y * P[n + 1] + z * P[n + 2] + w[k + 12] - e)
      hi.push(x * P[m] + y * P[m + 1] + z * P[m + 2] + w[k + 12] + e)
    }
    return [...lo, ...hi]
  })
  return { copy, at, boxes }
}
/** Todo lo que barre mientras el obturador está abierto. */
export function reachOf(boxes: readonly number[][]): Box {
  const out = emptyBox()
  for (const b of boxes) {
    boxGrow(out, [b[0], b[1], b[2]])
    boxGrow(out, [b[3], b[4], b[5]])
  }
  return out
}

/** Lo que se deforma: el primer triángulo (detrás va todo) y, por momento, posiciones y normales (9 por triángulo, en orden original). */
export type Bent = { from: number; positions: Float32Array[]; normals: Float32Array[] }

/**
 * Las cajas de abrir y de cerrar (12 números) entre las que, yendo recto de una a otra, cabe en cada momento la suya. Las de
 * los momentos de en medio que se salgan empujan las dos por igual.
 */
function fit(boxes: readonly ArrayLike<number>[], out: Float64Array): void {
  const n = boxes.length - 1, a = boxes[0], b = boxes[n]
  for (let k = 0; k < 6; k++) {
    let push = 0
    for (let i = 1; i < n; i++) {
      const d = a[k] + (i / n) * (b[k] - a[k]) - boxes[i][k]
      if (k < 3 ? d > push : d < push) push = d
    }
    // Un pelo de más: aquí caben menos decimales, y la tarjeta mezcla con los justos
    const e = (k < 3 ? 1.5e-6 : -1.5e-6) * Math.max(Math.abs(a[k]), Math.abs(b[k]))
    out[k] = a[k] - push - e
    out[6 + k] = b[k] - push - e
  }
}

/** Lo mismo cuando lo que se deforma ya está puesto (flesh.ts): solo falta la copa. */
export function moveCrown(bvh: BVH, forest: Forest, movers: readonly Mover[], card: { tris: Float32Array; norms: Uint32Array }, from: number, frames: number): Motion {
  const M = moveTree({ ...bvh, nodesF: new Float32Array(0), nodesI: new Int32Array(0) }, movers, null, false), nf = bvh.nodesF, ni = bvh.nodesI, close = forest.close!, boxesOf = new Map(movers.map((m) => [m.copy, m.boxes])), pair = new Float64Array(12)
  for (let j = bvh.crown! - 1; j >= 0; j--) {
    const o = j * 8, a = ni[o + 6], n = ni[o + 7], ends = forest.leafOf[j]?.ends, boxes = n < 0 ? boxesOf.get(a) : undefined
    if (ends) for (let k = 0; k < 6; k++) (nf[o + k] = ends[k]), (close[j * 6 + k] = ends[6 + k])
    else if (boxes) {
      fit(boxes, pair)
      for (let k = 0; k < 6; k++) (nf[o + k] = pair[k]), (close[j * 6 + k] = pair[6 + k])
    } else if (n === 0 && a > 0 && a < bvh.crown!) for (let k = 0; k < 6; k++) {
      const pick = k < 3 ? Math.min : Math.max
      nf[o + k] = pick(nf[a * 8 + k], nf[a * 8 + 8 + k])
      close[j * 6 + k] = pick(close[a * 6 + k], close[a * 6 + 6 + k])
    } else for (let k = 0; k < 6; k++) close[j * 6 + k] = nf[o + k]
  }
  return { ...M, close, from, frames, tri: card.tris, normals: new Float32Array(0), card: card.norms }
}

/** Las posturas de unas cuantas cosas que se mueven enteras, POSE_STRIDE números por momento de cada una. `at`: su matriz en cada momento. */
export function posesOf(list: readonly (readonly Mat4[])[], poses = new Float64Array(list.length * KEYS * POSE_STRIDE)): Float64Array {
  list.forEach((at, p) => {
    const parts = at.map(split)
    parts.forEach((a, k) => {
      const [x, y, z, w]: Quat = k < LAST ? qmul(qconj(a.q), parts[k + 1].q) : [0, 0, 0, 1], l = Math.hypot(x, y, z), s = w < 0 ? -1 : 1
      poses.set([...a.c, Math.atan2(l, Math.abs(w)), ...a.q, ...(l > 1e-12 ? [(s * x) / l, (s * y) / l, (s * z) / l] : [1, 0, 0]), ...a.t], (p * KEYS + k) * POSE_STRIDE)
    })
  })
  return poses
}

/** Pone en movimiento un árbol ya hecho: sus cajas al abrir y al cerrar, las posturas y lo que se deforma. */
export function moveTree(bvh: BVH, movers: readonly Mover[], bent: Bent | null, shared: boolean): Motion {
  const make = <T extends Float32Array | Float64Array | Int32Array>(Type: { new (b: ArrayBufferLike): T; BYTES_PER_ELEMENT: number }, n: number): T => new Type(shared ? new SharedArrayBuffer(n * Type.BYTES_PER_ELEMENT) : new ArrayBuffer(n * Type.BYTES_PER_ELEMENT))
  const poseOf = make(Int32Array, (bvh.copies?.at.length ?? 0) / 3).fill(-1), poses = make(Float64Array, movers.length * KEYS * POSE_STRIDE), boxesOf = new Map<number, number[][]>()
  movers.forEach((m, p) => {
    poseOf[m.copy] = p
    boxesOf.set(m.copy, m.boxes)
  })
  posesOf(movers.map((m) => m.at), poses)
  const frames = bent ? bent.positions.length : 0, size = bent ? bent.positions[0].length : 0, tri = make(Float32Array, frames * size), normals = make(Float32Array, frames * size), first = bent ? bent.from : 0x7fffffff
  for (let f = 0; f < frames; f++) {
    const P = bent!.positions[f]
    normals.set(bent!.normals[f], f * size)
    for (let i = 0; i < size; i += 9) {
      const s = (bvh.triSrc[first + i / 9] - first) * 9, d = f * size + i
      for (let k = 0; k < 9; k++) tri[d + k] = k < 3 ? P[s + k] : P[s + k] - P[s + (k % 3)]
    }
  }
  /** Las cajas de unos triángulos que se deforman, una por momento. */
  const leaf = (a: number, n: number): number[][] => Array.from({ length: frames }, (_, f) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let i = f * size + (a - first) * 9, e = i + n * 9; i < e; i += 9)
      for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) {
        const v = tri[i + k] + (c ? tri[i + c * 3 + k] : 0)
        if (v < b[k]) b[k] = v
        if (v > b[3 + k]) b[3 + k] = v
      }
    return b
  })
  // De las hojas a la raíz: los hijos van siempre detrás del padre
  const nf = bvh.nodesF, ni = bvh.nodesI, count = nf.length / 8, close = make(Float32Array, count * 6), moves = new Uint8Array(count), pair = new Float64Array(12)
  for (let j = count - 1; j >= 0; j--) {
    const o = j * 8, a = ni[o + 6], n = ni[o + 7], boxes = n < 0 ? boxesOf.get(a) : n > 0 && a >= first ? leaf(a, n) : undefined
    if (boxes) {
      moves[j] = 1
      fit(boxes, pair)
      for (let k = 0; k < 6; k++) {
        nf[o + k] = pair[k]
        close[j * 6 + k] = pair[6 + k]
      }
    } else if (n === 0 && a > 0 && (moves[a] || moves[a + 1])) {
      moves[j] = 1
      for (let k = 0; k < 6; k++) {
        const pick = k < 3 ? Math.min : Math.max
        nf[o + k] = pick(nf[a * 8 + k], nf[a * 8 + 8 + k])
        close[j * 6 + k] = pick(close[a * 6 + k], close[a * 6 + 6 + k])
      }
    } else for (let k = 0; k < 6; k++) close[j * 6 + k] = nf[o + k]
  }
  return { close, keys: KEYS, poseOf, poses, from: first, frames, tri, normals }
}

