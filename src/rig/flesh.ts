// El cuerpo contra el que da lo que cuelga: la espalda para una coleta, las patas para una cola. Doblar la malla entera en cada instante sería caro y no
// hace falta: a cada hueso se le da el trozo de piel que manda, quieto, y es el punto que cuelga el que se lleva a los ejes de ese hueso.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { type Collider, DEPTH, buildCollider, nearestOf } from "../cloth/collider.ts"
import { type Obj, type State, neutralMesh } from "../core/doc.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import { type Quat, evalPose, qconj, qmul, qrot } from "./rig.ts"

type Posed = ReturnType<typeof evalPose>
/** El trozo de piel que manda un hueso, y la bola que lo encierra. Su árbol se hace la primera vez que algo se le acerca: casi ninguno llega a hacer falta. */
type Part = { readonly bone: number; readonly skin: () => Collider; readonly mid: Vec3; readonly far: number }
export type Flesh = { readonly parts: readonly Part[]; readonly rests: Posed; /** Lo que cada punta que cuelga guarda de distancia; cero, la que ya nace metida en el cuerpo. */ readonly keep: readonly number[]; /** Lo que ya hay en reposo a lo largo de cada hueso, en GAPS sitios: uno que rodea un cráneo pasa más cerca por el medio que por la punta, y ahí no hay que separarlo más de lo que está. */ readonly gaps: readonly (readonly number[])[]; /** Hasta qué hondura se saca a un punto. */ readonly reach: number }

const tmp = new Float64Array(6), GAPS = 6
/** Lo más cerca que está un punto (en reposo, en los ejes del esqueleto) de un trozo de piel: por dónde y hacia dónde. Dentro, en negativo. */
function touch({ skin, mid, far }: Part, p: Vec3, reach: number): { d: number; at: Vec3; n: Vec3 } | null {
  if (v3.dist(p, mid) > far + reach || !nearestOf(skin(), p[0], p[1], p[2], reach, tmp, 0)) return null
  const at: Vec3 = [tmp[0], tmp[1], tmp[2]], n: Vec3 = [tmp[3], tmp[4], tmp[5]], away = v3.sub(p, at), l = v3.len(away)
  // El trozo está cortado por sus bordes: de lado, junto a uno, no se sabe si se está dentro
  return l > 1e-6 && Math.abs(v3.dot(away, n)) < 0.5 * l ? null : { d: DEPTH[0], at, n }
}
/** La piel de un esqueleto, repartida entre los huesos que no cuelgan. `chain`: los que cuelgan, con su número. */
export function fleshOf(state: State, rig: Obj, chain: readonly number[]): Flesh | null {
  const { bones } = rig.rig!, loose = new Set(chain), rests = evalPose(bones, {}), parts: Part[] = [], width: number[][] = chain.map(() => []), place = new Map(chain.map((i, k) => [i, k]))
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const o of state.objects.values()) {
    const sk = o.skin
    // Las hebras no paran nada, ni a sí mismas: la raíz de una melena va con la cabeza y la habría empujado a ella
    if (!sk || sk.rig !== rig.id || !o.visible || o.tags.includes("strands")) continue
    const m = neutralMesh(o)
    if (sk.n !== m.nv) continue
    const B = [...sk.bind], P = new Array<number>(m.nv * 3), boss = new Int32Array(m.nv)
    for (let v = 0; v < m.nv; v++) {
      const p = m4.point(B, m.vert(v))
      P[v * 3] = p[0]; P[v * 3 + 1] = p[1]; P[v * 3 + 2] = p[2]
      lo = v3.min(lo, p); hi = v3.max(hi, p)
      let b = 0
      for (let k = 1; k < 4; k++) if (sk.w[v * 4 + k] > sk.w[v * 4 + b]) b = k
      const i = (boss[v] = sk.idx[v * 4 + b]), k = place.get(i)
      if (k !== undefined) { const a = rests.head[i], d = v3.sub(rests.tail[i], a), u = Math.max(0, Math.min(1, v3.dot(v3.sub(p, a), d) / (v3.dot(d, d) || 1))); width[k].push(v3.dist(p, v3.add(a, v3.scale(d, u)))) }
    }
    const faces = new Map<number, number[]>()
    for (let f = 0; f < m.nf; f++) { const i = boss[m.FV[m.FO[f]]]; if (loose.has(i)) continue; const l = faces.get(i); if (l) l.push(f); else faces.set(i, [f]) }
    for (const [bone, list] of faces) {
      const FV: number[] = [], FO = [0]
      let a: Vec3 = [Infinity, Infinity, Infinity], b: Vec3 = [-Infinity, -Infinity, -Infinity]
      for (const f of list) { for (const v of m.face(f)) { FV.push(v); const p: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]; a = v3.min(a, p); b = v3.max(b, p) } FO.push(FV.length) }
      let made: Collider | null = null
      parts.push({ bone, skin: () => (made ??= buildCollider([{ mesh: new PolyMesh(P, FO, FV, new Array(list.length).fill(0), new Array(list.length).fill(0), [""]), world: m4.identity() }])!), mid: v3.scale(v3.add(a, b), 0.5), far: v3.dist(a, b) / 2 })
    }
  }
  if (!parts.length) return null
  const size = v3.dist(lo, hi), look = 0.06 * size
  const keep = chain.map((i, k) => {
    const w = width[k].sort((a, b) => a - b), thick = w.length ? w[Math.floor(w.length * 0.6)] : 0.01 * size
    let near = Infinity
    for (const part of parts) { const t = touch(part, rests.tail[i], look); if (t) near = Math.min(near, t.d) }
    // Si en reposo ya va pegada, que siga igual de pegada
    return near <= 0 ? 0 : Math.min(thick, near)
  })
  const gaps = chain.map((i, k) => Array.from({ length: GAPS }, (_, c) => { const p = v3.lerp(rests.head[i], rests.tail[i], (c + 1) / GAPS); let near = keep[k]; for (const part of parts) { const t = touch(part, p, look); if (t) near = Math.min(near, t.d) } return near }))
  // Solo se mira junto a la piel: en cada paso se avanza poco, y así sale por donde ha entrado y no por el otro lado
  return keep.some((v) => v > 0) ? { parts, rests, keep, gaps, reach: Math.max(...keep) + 0.015 * size } : null
}
/** Un punto que cuelga, en los ejes del esqueleto con su pose `now`: si se ha metido en el cuerpo, por dónde sale y hacia dónde mira ahí la piel. */
export function pushedOut({ parts, rests, keep, gaps, reach }: Flesh, now: Posed, k: number, point: Vec3, u = 1): { p: Vec3; n: Vec3 } | null {
  if (!(keep[k] > 0)) return null
  const x = Math.min(GAPS - 1, Math.max(0, u * GAPS - 1)), c = Math.floor(x), far = gaps[k][c] + ((gaps[k][c + 1] ?? gaps[k][c]) - gaps[k][c]) * (x - c)
  let p = point, n: Vec3 | null = null
  for (const part of parts) {
    const { bone } = part, turn: Quat = qmul(now.q[bone], qconj(rests.q[bone])), own = v3.add(rests.head[bone], qrot(qconj(turn), v3.sub(p, now.head[bone]))), t = touch(part, own, reach)
    if (t && t.d < far) { n = qrot(turn, t.n); p = v3.add(now.head[bone], qrot(turn, v3.sub(v3.add(t.at, v3.scale(t.n, far)), rests.head[bone]))) }
  }
  return n && { p, n }
}
