// Lo que cuelga y va detrás: una coleta, una cola, unas orejas, una antena. Es una cuerda: un punto con peso en la punta de cada hueso, los largos
// fijos, y un muelle que lleva cada punto a donde lo pone la animación, más flojo cuanto más lejos. Al moverse el cuerpo se queda atrás, se pasa y
// vuelve. Cada muelle tira hacia el sitio de la animación y no hacia donde vaya el hueso de encima: si no, cada uno agrandaría el vaivén del
// anterior y la punta daría latigazos. Como en la postura de partida ya cuelga con su peso, de la gravedad solo cuenta lo que cambia.

import type { Field } from "../core/force.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Bone, type Pose, type Quat, QI, evalPose, qbetween, qconj, qmul, qnorm, qrot } from "./rig.ts"
import { type Flesh, pushedOut } from "./flesh.ts"

export type Swing = {
  /** Cuántas veces por segundo iría y vendría. */
  readonly rate: number
  /** Cuánto tarda en pararse: 0, nunca; 1, sin pasarse. */
  readonly damp: number
  /** Cuánto le tira el peso. */
  readonly weight: number
  /** Lo más que se aparta de su sitio, en grados. */
  readonly limit: number
}
/** Cómo está el esqueleto en un instante, sin el vaivén: su pose y su sitio en el mundo. */
export type Moment = { readonly pose: Pose; readonly world: Mat4 }

const SUB = 8
/** Lo que se lleva el aire a algo ligero que cuelga: a cuánto lo acelera por cada m/s que va más deprisa que él, 1/s. */
const CATCH = 3, PUSH = new Float64Array(3), AIR = new Float64Array(3)
/**
 * Lo que hay que girar cada hueso de `chain` (los de arriba, antes) en cada instante, encima de lo que diga su pose. `at(k)`: el instante número k, cada
 * `dt` segundos; antes del primero, todo llevaba un rato quieto. `flesh`: el cuerpo que no se atraviesa.
 */
export function swing(bones: readonly Bone[], chain: readonly string[], count: number, dt: number, at: (k: number) => Moment, how: Swing, flesh: Flesh | null = null, field: Field | null = null): { deltas: Map<string, Quat>[]; most: number } {
  const index = new Map(bones.map((b, i) => [b.name, i])), list = chain.map((n) => index.get(n)!), mine = new Map(list.map((i, k) => [i, k])), up = list.map((i) => { const p = bones[i].parent; return p === null ? -1 : mine.get(index.get(p)!) ?? -1 }), rests = evalPose(bones, {}), h = dt / SUB, top = Math.cos((how.limit * Math.PI) / 180), out: Map<string, Quat>[] = []
  // A qué altura de la cuerda está cada uno, y de cuántos es
  const deep = up.map(() => 0)
  up.forEach((p, k) => { deep[k] = p < 0 ? 0 : deep[p] + 1 })
  const longest = Math.max(...deep) + 1, w2 = deep.map((d) => (2 * Math.PI * how.rate * (1 - (0.45 * d) / longest)) ** 2), slow = 1 - Math.exp(-2 * how.damp * 2 * Math.PI * how.rate * h)
  /** Los sitios de la animación en un instante, en el mundo: dónde empieza cada hueso, dónde acaba, y lo que cambia la gravedad respecto a la postura de partida. */
  const placed = ({ pose, world: W }: Moment): { head: Vec3[]; tail: Vec3[]; hang: Vec3[]; own: ReturnType<typeof evalPose>; W: Mat4; back: Mat4 | null } => {
    const p = evalPose(bones, pose), s = v3.len([W[0], W[1], W[2]]) || 1
    return { own: p, W, back: flesh && m4.invert(W), head: list.map((i) => m4.point(W, p.head[i])), tail: list.map((i) => m4.point(W, p.tail[i])), hang: list.map((i) => v3.scale(v3.sub([0, 0, -1], v3.scale(m4.dir(W, qrot(qmul(p.q[i], qconj(rests.q[i])), [0, 0, -1])), 1 / s)), 9.81 * how.weight)) }
  }
  // En cuántos sitios de cada hueso se mira si da en el cuerpo: uno por cada dos veces lo que guarda de distancia
  const looks = list.map((i, k) => (flesh && flesh.keep[k] > 0 ? Math.max(1, Math.min(6, Math.ceil(v3.dist(rests.head[i], rests.tail[i]) / (2.5 * flesh.keep[k])))) : 0))
  let last = at(0), goal = placed(last), most = 0
  const X = goal.tail.map((p) => p.slice() as unknown as Vec3), V = list.map((): Vec3 => [0, 0, 0])
  for (let k = 0; k < count; k++) {
    const now = at(k)
    for (let s = 1; s <= SUB; s++) {
      field?.at((k - 1 + s / SUB) * dt)
      const u = s / SUB, to = placed(k === 0 ? now : { pose: between(last.pose, now.pose, u), world: mixed(last.world, now.world, u) }), was = X.slice()
      const from = (i: number): Vec3 => (up[i] < 0 ? to.head[i] : v3.add(X[up[i]], v3.sub(to.head[i], to.tail[up[i]]))), long = (i: number): number => v3.dist(to.head[i], to.tail[i])
      for (let i = 0; i < list.length; i++) {
        // El freno lleva a cada punto hacia la velocidad que tendría si fuera pegado al cuerpo
        const body = v3.scale(v3.sub(to.tail[i], goal.tail[i]), 1 / h), a = v3.add(v3.scale(v3.sub(to.tail[i], X[i]), w2[i]), to.hang[i])
        V[i] = v3.add(V[i], v3.scale(a, h))
        // Las fuerzas de la escena: lo que pesa poco lo lleva el aire
        if (field) {
          PUSH.fill(0); AIR.fill(0)
          if (field.pulls) field.pull(X[i][0], X[i][1], X[i][2], PUSH)
          if (field.airy) { field.air(X[i][0], X[i][1], X[i][2], AIR); const near = 0.35 + (0.65 * (deep[i] + 1)) / longest, k = CATCH * near * (1 - Math.exp(-Math.hypot(AIR[0], AIR[1], AIR[2]) / 3)); for (let c = 0; c < 3; c++) PUSH[c] += (AIR[c] - V[i][c]) * k }
          V[i] = v3.add(V[i], [PUSH[0] * h, PUSH[1] * h, PUSH[2] * h])
          if (field.thicks) V[i] = v3.scale(V[i], Math.exp(-field.thick(X[i][0], X[i][1], X[i][2]) * h))
        }
        V[i] = v3.add(V[i], v3.scale(v3.sub(body, V[i]), slow))
        X[i] = v3.add(X[i], v3.scale(V[i], h))
      }
      // Al que se saca del cuerpo se le quita la velocidad que lleve hacia dentro
      const skin: (Vec3 | null)[] = list.map(() => null), shift = (i: number, d: Vec3, n: Vec3): void => { X[i] = v3.add(X[i], d); skin[i] = n }
      /** Saca un hueso, mirando también por el medio: las dos puntas pueden estar fuera y él atravesarlo. */
      const clear = (i: number): void => {
        if (!flesh) return
        for (let c = looks[i]; c > 0; c--) {
          const u = c / looks[i], a = from(i), r = pushedOut(flesh, to.own, i, m4.point(to.back!, v3.lerp(a, X[i], u)), u)
          if (!r) continue
          const d = v3.sub(m4.point(to.W, r.p), v3.lerp(a, X[i], u)), n = v3.norm(m4.dir(to.W, r.n)), free = up[i] >= 0, k = free ? 1 / (u * u + (1 - u) * (1 - u)) : 1 / Math.max(u, 0.3)
          shift(i, v3.scale(d, free ? k * u : k), n)
          if (free) shift(up[i], v3.scale(d, k * (1 - u)), n)
        }
      }
      // Los largos: cada hueso tira de sus dos puntas por igual…
      for (let n = 0; n < 4; n++) for (let i = 0; i < list.length; i++) {
        const p = from(i), d = v3.sub(X[i], p), l = v3.len(d) || 1, off = v3.scale(d, (long(i) - l) / l)
        if (up[i] < 0) X[i] = v3.add(X[i], off)
        else { X[i] = v3.add(X[i], v3.scale(off, 0.5)); X[up[i]] = v3.sub(X[up[i]], v3.scale(off, 0.5)) }
        clear(i)
      }
      // … y al final, de arriba abajo, exactos y sin pasarse del tope
      for (let i = 0; i < list.length; i++) {
        const p = from(i), l = long(i), e = v3.norm(v3.sub(to.tail[i], to.head[i]))
        let d = v3.norm(v3.sub(X[i], p))
        const cos = v3.dot(d, e)
        if (cos < top) { const side = v3.norm(v3.sub(d, v3.scale(e, cos))); d = v3.add(v3.scale(e, top), v3.scale(side, Math.sqrt(1 - top * top))) }
        X[i] = v3.add(p, v3.scale(d, l))
        // El largo exacto puede haberlo vuelto a meter: se gira hasta que salga
        most = Math.max(most, (Math.acos(Math.min(1, Math.max(-1, v3.dot(d, e)))) * 180) / Math.PI)
        V[i] = v3.scale(v3.sub(X[i], was[i]), 1 / h)
        const n = skin[i], into = n ? v3.dot(v3.sub(V[i], v3.scale(v3.sub(to.tail[i], goal.tail[i]), 1 / h)), n) : 0
        if (n && into < 0) V[i] = v3.sub(V[i], v3.scale(n, into))
      }
      goal = to
    }
    // De los puntos a los giros: lo que le falta a cada hueso después de lo que ya han girado los de encima
    const p = evalPose(bones, now.pose), back = m4.invert(now.world), extra: Quat[] = [], deltas = new Map<string, Quat>()
    list.forEach((i, n) => {
      const above = up[n] < 0 ? QI : extra[up[n]], from = up[n] < 0 ? goal.head[n] : v3.add(X[up[n]], v3.sub(goal.head[n], goal.tail[up[n]])), d = m4.dir(back, v3.sub(X[n], from)), was = qrot(above, v3.sub(p.tail[i], p.head[i])), more = v3.len(was) > 1e-9 && v3.len(d) > 1e-9 ? qbetween(v3.norm(was), v3.norm(d)) : QI, q = qmul(above, p.q[i])
      extra[n] = qnorm(qmul(more, above))
      deltas.set(bones[i].name, qnorm(qmul(qconj(q), qmul(more, q))))
    })
    out.push(deltas)
    last = now
  }
  return { deltas: out, most }
}
/** A medio camino entre dos poses y entre dos sitios muy cercanos. */
function between(a: Pose, b: Pose, u: number): Pose {
  if (a === b) return a
  const out: { [k: string]: Pose[string] } = {}
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const p = a[k], q = b[k], A = p?.q ?? QI, B = q?.q ?? QI, s = A[0] * B[0] + A[1] * B[1] + A[2] * B[2] + A[3] * B[3] < 0 ? -1 : 1; out[k] = { ...(q ?? p), q: qnorm(A.map((x, i) => x + (B[i] * s - x) * u) as unknown as Quat), ...(p?.t || q?.t ? { t: v3.lerp(p?.t ?? [0, 0, 0], q?.t ?? [0, 0, 0], u) } : {}) } }
  return out
}
const mixed = (a: Mat4, b: Mat4, u: number): Mat4 => (a === b ? b : (a.map((x, i) => x + (b[i] - x) * u) as unknown as Mat4))
