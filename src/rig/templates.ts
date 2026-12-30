// Plantillas de esqueleto: bípedo, cuadrúpedo y cadena, ajustadas a un objeto. No basta con la caja (un personaje
// con los brazos en cruz y otro con los brazos caídos tienen cajas muy distintas), así que se miran también sus
// vértices: dónde están las piernas, hasta dónde llegan los brazos, por dónde pasa la línea central de una cola.
// Todo en coordenadas del mundo. El frente es −Y; «.l» es la izquierda anatómica, que cae en +X.

import type { Vec3, Box } from "../math/vec.ts"

export type BoneSpec = { name: string; parent: string | null; head: Vec3; tail: Vec3; rigid?: boolean }

/** Media de lo que devuelve `f` en los vértices que cumplen `keep`; null si no hay ninguno. */
function meanOf(P: ArrayLike<number>, keep: (x: number, y: number, z: number) => boolean, f: (x: number, y: number, z: number) => number): number | null {
  let s = 0, n = 0
  for (let i = 0; i + 2 < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    if (keep(x, y, z)) {
      s += f(x, y, z)
      n++
    }
  }
  return n ? s / n : null
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const mirrorX = (p: Vec3, cx: number): Vec3 => [2 * cx - p[0], p[1], p[2]]

/** Añade un lado (.l, en +X) y su reflejo (.r). */
function sided(out: BoneSpec[], cx: number, list: BoneSpec[]): void {
  for (const b of list) out.push({ ...b, name: `${b.name}.l`, parent: b.parent && list.some((x) => x.name === b.parent) ? `${b.parent}.l` : b.parent })
  for (const b of list) out.push({ name: `${b.name}.r`, parent: b.parent && list.some((x) => x.name === b.parent) ? `${b.parent}.r` : b.parent, head: mirrorX(b.head, cx), tail: mirrorX(b.tail, cx) })
}

/**
 * Bípedo de pie mirando a −Y: cadera, columna, pecho, cuello, cabeza; clavícula, brazo, antebrazo y mano; muslo,
 * pierna y pie. Las alturas salen de proporciones humanas sobre la altura del objeto; la separación de las piernas,
 * la profundidad del cuerpo, la cabeza, la punta del pie y la de la mano salen de sus vértices.
 */
export function bipedBones(P: ArrayLike<number>, box: Box, arms: "auto" | "t" | "down" = "auto"): { bones: BoneSpec[]; info: Record<string, unknown> } {
  const H = box.max[2] - box.min[2]
  const z = (f: number) => box.min[2] + f * H
  const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2
  const inBand = (lo: number, hi: number) => (_x: number, _y: number, zz: number) => zz >= z(lo) && zz <= z(hi)
  const spineY = meanOf(P, (x, y, zz) => zz >= z(0.55) && zz <= z(0.8) && Math.abs(x - cx) < 0.12 * H, (_x, y) => y) ?? cy
  // La columna, el cuello y la cabeza van justo en el plano de simetría: así reflejar y voltear poses es exacto
  const headX = cx
  const headY = meanOf(P, inBand(0.88, 1), (_x, y) => y) ?? spineY
  const legX = clamp(meanOf(P, inBand(0.1, 0.4), (x) => Math.abs(x - cx)) ?? 0.085 * H, 0.03 * H, 0.2 * H)
  const legY = meanOf(P, inBand(0.1, 0.4), (_x, y) => y) ?? cy
  let toeY = Infinity
  for (let i = 0; i + 2 < P.length; i += 3) if (P[i + 2] <= z(0.06) && P[i] > cx) toeY = Math.min(toeY, P[i + 1])
  if (!Number.isFinite(toeY) || toeY > legY - 0.04 * H) toeY = legY - 0.12 * H
  // Hasta dónde llega el lado izquierdo (+X) entre la cadera y la cabeza: la mano, si los brazos están abiertos
  let R: Vec3 = [cx, cy, z(0.5)]
  for (let i = 0; i + 2 < P.length; i += 3) if (P[i + 2] >= z(0.35) && P[i + 2] <= z(0.97) && P[i] > R[0]) R = [P[i], P[i + 1], P[i + 2]]
  const span = R[0] - cx
  const chestHalf = (() => {
    let m = 0
    for (let i = 0; i + 2 < P.length; i += 3) if (P[i + 2] >= z(0.72) && P[i + 2] <= z(0.8)) m = Math.max(m, Math.abs(P[i] - cx))
    return m || 0.15 * H
  })()
  const shoulderX = Math.min(0.115 * H, 0.8 * chestHalf)
  const pose = arms === "auto" ? (span > 0.3 * H ? "t" : "down") : arms
  const S: Vec3 = [cx + shoulderX, spineY, z(0.805)]
  let tip: Vec3
  if (pose === "t") {
    tip = [R[0] - 0.01 * H, R[1], R[2]]
  } else {
    tip = [cx + Math.max(shoulderX + 0.02 * H, span - 0.035 * H), spineY, z(0.4)]
  }
  const along = (f: number): Vec3 => [S[0] + (tip[0] - S[0]) * f, S[1] + (tip[1] - S[1]) * f, S[2] + (tip[2] - S[2]) * f]
  // Proporciones de brazo, antebrazo y mano (0.172 : 0.157 : 0.108 de la altura); el codo, un poco atrás
  const elbow = along(0.394), wrist = along(0.753)
  elbow[1] += 0.012 * H
  const bones: BoneSpec[] = [
    { name: "cadera", parent: null, head: [cx, spineY, z(0.5)], tail: [cx, spineY, z(0.59)] },
    { name: "columna", parent: "cadera", head: [cx, spineY, z(0.59)], tail: [cx, spineY, z(0.7)] },
    { name: "pecho", parent: "columna", head: [cx, spineY, z(0.7)], tail: [cx, spineY, z(0.815)] },
    { name: "cuello", parent: "pecho", head: [cx, spineY, z(0.815)], tail: [headX, headY, z(0.875)] },
    { name: "cabeza", parent: "cuello", head: [headX, headY, z(0.875)], tail: [headX, headY, z(1)], rigid: true },
  ]
  sided(bones, cx, [
    { name: "clavicula", parent: "pecho", head: [cx + 0.02 * H, spineY, z(0.8)], tail: S },
    { name: "brazo", parent: "clavicula", head: S, tail: elbow },
    { name: "antebrazo", parent: "brazo", head: elbow, tail: wrist },
    { name: "mano", parent: "antebrazo", head: wrist, tail: tip },
    { name: "muslo", parent: "cadera", head: [cx + legX, legY, z(0.53)], tail: [cx + legX, legY - 0.008 * H, z(0.285)] },
    { name: "pierna", parent: "muslo", head: [cx + legX, legY - 0.008 * H, z(0.285)], tail: [cx + legX, legY, z(0.05)] },
    { name: "pie", parent: "pierna", head: [cx + legX, legY, z(0.05)], tail: [cx + legX, toeY + 0.025 * H, z(0.015)] },
  ])
  return { bones, info: { template: "biped", height: Math.round(H * 1000) / 1000, arms: pose === "t" ? "abiertos (en T o en A)" : "caídos", legGap: Math.round(2 * legX * 1000) / 1000 } }
}

/**
 * Cuadrúpedo mirando a −Y: cadera, columna, pecho, cuello, cabeza y cola; patas delanteras (brazo, antebrazo,
 * mano) y traseras (muslo, pierna, pie). Las patas se colocan donde están los vértices bajos de la malla.
 */
export function quadrupedBones(P: ArrayLike<number>, box: Box): { bones: BoneSpec[]; info: Record<string, unknown> } {
  const H = box.max[2] - box.min[2], L = box.max[1] - box.min[1]
  const z = (f: number) => box.min[2] + f * H
  const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2
  const yb = box.max[1], yf = box.min[1]
  const low = (_x: number, _y: number, zz: number) => zz <= z(0.25)
  const backY = meanOf(P, (x, y, zz) => low(x, y, zz) && y > cy, (_x, y) => y) ?? yb - 0.2 * L
  const frontY = meanOf(P, (x, y, zz) => low(x, y, zz) && y <= cy, (_x, y) => y) ?? yf + 0.25 * L
  const legX = clamp(meanOf(P, low, (x) => Math.abs(x - cx)) ?? 0.3 * (box.max[0] - box.min[0]) / 2, 0.02 * H, 0.6 * H)
  // Altura del lomo: en la rodaja central, un tercio por debajo de la parte de arriba
  let top = -Infinity, belly = Infinity
  for (let i = 0; i + 2 < P.length; i += 3)
    if (Math.abs(P[i + 1] - cy) < 0.1 * L) {
      top = Math.max(top, P[i + 2])
      belly = Math.min(belly, P[i + 2])
    }
  const spineZ = Number.isFinite(top) && top > belly ? top - 0.3 * (top - belly) : z(0.72)
  const headZ = meanOf(P, (_x, y) => y < yf + 0.15 * L, (_x, _y, zz) => zz) ?? z(0.8)
  const tailZ = meanOf(P, (_x, y) => y > yb - 0.08 * L, (_x, _y, zz) => zz) ?? spineZ
  const hipY = backY + 0.04 * L
  const bones: BoneSpec[] = [
    { name: "cadera", parent: null, head: [cx, hipY, spineZ], tail: [cx, backY - 0.08 * L, spineZ] },
    { name: "columna", parent: "cadera", head: [cx, backY - 0.08 * L, spineZ], tail: [cx, (backY + frontY) / 2, spineZ] },
    { name: "pecho", parent: "columna", head: [cx, (backY + frontY) / 2, spineZ], tail: [cx, frontY, spineZ] },
    { name: "cuello", parent: "pecho", head: [cx, frontY, spineZ], tail: [cx, yf + 0.18 * L, headZ] },
    { name: "cabeza", parent: "cuello", head: [cx, yf + 0.18 * L, headZ], tail: [cx, yf, headZ], rigid: true },
    { name: "cola", parent: "cadera", head: [cx, hipY, spineZ], tail: [cx, Math.max(yb, hipY + 0.05 * L), tailZ] },
  ]
  const legTop = spineZ - 0.05 * H
  sided(bones, cx, [
    { name: "brazo", parent: "pecho", head: [cx + legX, frontY, legTop], tail: [cx + legX, frontY + 0.02 * L, z(0.4)] },
    { name: "antebrazo", parent: "brazo", head: [cx + legX, frontY + 0.02 * L, z(0.4)], tail: [cx + legX, frontY, z(0.12)] },
    { name: "mano", parent: "antebrazo", head: [cx + legX, frontY, z(0.12)], tail: [cx + legX, frontY - 0.03 * L, z(0.01)] },
    { name: "muslo", parent: "cadera", head: [cx + legX, backY, legTop], tail: [cx + legX, backY - 0.03 * L, z(0.4)] },
    { name: "pierna", parent: "muslo", head: [cx + legX, backY - 0.03 * L, z(0.4)], tail: [cx + legX, backY + 0.02 * L, z(0.12)] },
    { name: "pie", parent: "pierna", head: [cx + legX, backY + 0.02 * L, z(0.12)], tail: [cx + legX, backY - 0.02 * L, z(0.01)] },
  ])
  return { bones, info: { template: "quadruped", height: Math.round(H * 1000) / 1000, length: Math.round(L * 1000) / 1000, legGap: Math.round(2 * legX * 1000) / 1000 } }
}

/**
 * Cadena de `count` huesos. Con `from`/`to`, en línea recta entre esos puntos. Con un objeto, a lo largo del eje más
 * largo de su caja (empezando por el lado `start`), siguiendo la línea central de sus vértices: una cola o un
 * tentáculo curvos quedan con los huesos dentro.
 */
export function chainBones(prefix: string, count: number, opts: { from?: Vec3; to?: Vec3; P?: ArrayLike<number>; box?: Box; start?: string }): { bones: BoneSpec[]; info: Record<string, unknown> } {
  const n = Math.max(1, Math.min(64, Math.round(count)))
  const joints: Vec3[] = []
  if (opts.from && opts.to) {
    for (let k = 0; k <= n; k++) joints.push([0, 1, 2].map((a) => opts.from![a] + ((opts.to![a] - opts.from![a]) * k) / n) as Vec3)
  } else {
    const box = opts.box!, P = opts.P ?? []
    const size = [0, 1, 2].map((a) => box.max[a] - box.min[a])
    const SIDES: Record<string, [number, number]> = { left: [0, -1], right: [0, 1], front: [1, -1], back: [1, 1], bottom: [2, -1], top: [2, 1] }
    let axis = size.indexOf(Math.max(...size)), sign = -1
    if (opts.start && SIDES[opts.start]) [axis, sign] = SIDES[opts.start]
    const lo = box.min[axis], len = size[axis] || 1e-6
    const center: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
    for (let k = 0; k <= n; k++) {
      // Del lado de salida al contrario; cada articulación, en el centro de los vértices de su rodaja
      const f = sign < 0 ? k / n : 1 - k / n
      const s = lo + f * len, half = len / (2 * n)
      const c: Vec3 = [...center] as Vec3
      for (const a of [0, 1, 2]) {
        if (a === axis) continue
        const m = meanOf(P, (x, y, zz) => Math.abs([x, y, zz][axis] - s) <= half, (x, y, zz) => [x, y, zz][a])
        if (m !== null) c[a] = m
      }
      c[axis] = s
      joints.push(c)
    }
  }
  const bones: BoneSpec[] = []
  for (let k = 0; k < n; k++) bones.push({ name: `${prefix}.${k + 1}`, parent: k ? `${prefix}.${k}` : null, head: joints[k], tail: joints[k + 1] })
  return { bones, info: { template: "chain", count: n } }
}
