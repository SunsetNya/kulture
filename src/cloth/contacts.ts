// Qué toca un punto: los triángulos que tiene cerca, por qué lado y a qué distancia. Son cuentas sueltas sobre listas de números: las usa quien choca con
// algo (collider.ts) y los hilos del corro, que las hacen de muchos puntos a la vez para la tela.

import { hypot } from "../math/vec.ts"

/** Aquello con lo que se choca, como lo deja `buildCollider`: un árbol, sus triángulos y las normales que dicen qué lado es fuera. */
export type Walls = { readonly tree: { readonly nodesF: Float32Array; readonly nodesI: Int32Array }; readonly tri: Float64Array; readonly nrm: Float64Array }

const STACK = new Int32Array(256)
/** Punto más cercano de un triángulo a p: deja el punto en CP y devuelve en qué parte cae (0 cara, 1–3 arista, 4–6 vértice). */
const CP = new Float64Array(3)
function at(x: number, y: number, z: number, code: number): number {
  CP[0] = x
  CP[1] = y
  CP[2] = z
  return code
}
function closest(T: Float64Array, o: number, px: number, py: number, pz: number): number {
  const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8]
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az
  const apx = px - ax, apy = py - ay, apz = pz - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) return at(ax, ay, az, 4)
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) return at(bx, by, bz, 5)
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    // Con las dos esquinas en el mismo sitio, da igual: la esquina
    const v = d1 > d3 ? d1 / (d1 - d3) : 0
    return at(ax + abx * v, ay + aby * v, az + abz * v, 1)
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) return at(cx, cy, cz, 6)
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 > d6 ? d2 / (d2 - d6) : 0
    return at(ax + acx * w, ay + acy * w, az + acz * w, 3)
  }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const u = d4 - d3 + (d5 - d6), w = u > 0 ? (d4 - d3) / u : 0
    return at(bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w, 2)
  }
  const k = 1 / (va + vb + vc), v = vb * k, w = vc * k
  return at(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w, 0)
}

/** Cuántos contactos distintos puede tener un punto (mesa y pared a la vez, un rincón…). */
export const CONTACTS = 3
/**
 * Contactos de un punto a menos de `radius`: por cada uno, 6 números en `out` (punto de la superficie y normal hacia
 * fuera). El primero es el más cercano, y vale también si el punto ya está dentro; los demás, caras de frente que
 * miran hacia otro lado. Devuelve cuántos hay; en DEPTH deja la distancia al primero (negativa = dentro).
 */
export const DEPTH = new Float64Array(1)
/** De qué triángulo ha salido cada contacto de los que acaba de encontrar `contactsOf`. */
export const WHICH = new Int32Array(CONTACTS)
const slotD = new Float64Array(CONTACTS), slotT = new Int32Array(CONTACTS)
export function contactsOf(c: Walls, px: number, py: number, pz: number, radius: number, out: Float64Array, at: number): number {
  const F = c.tree.nodesF, I = c.tree.nodesI, T = c.tri, N = c.nrm, tiny = 1e-9
  let best = radius * radius, bt = -1, code = 0, bx = 0, by = 0, bz = 0, extra = 0, sp = 0
  const r2 = best
  STACK[sp++] = 0
  while (sp) {
    const o = STACK[--sp] * 8
    let d2 = 0, d = F[o] - px
    if (d > 0) d2 += d * d
    else if ((d = px - F[o + 3]) > 0) d2 += d * d
    d = F[o + 1] - py
    if (d > 0) d2 += d * d
    else if ((d = py - F[o + 4]) > 0) d2 += d * d
    d = F[o + 2] - pz
    if (d > 0) d2 += d * d
    else if ((d = pz - F[o + 5]) > 0) d2 += d * d
    if (d2 > r2) continue
    const count = I[o + 7]
    if (!count) {
      STACK[sp++] = I[o + 6]
      STACK[sp++] = I[o + 6] + 1
      continue
    }
    for (let t = I[o + 6]; t < I[o + 6] + count; t++) {
      // Lo que falta hasta su plano: si con eso ya no puede ser ni el más cercano ni otro contacto, no hace falta su punto
      const l = t * 21, v = t * 9, nx = N[l], ny = N[l + 1], nz = N[l + 2], away = nx * (px - T[v]) + ny * (py - T[v + 1]) + nz * (pz - T[v + 2]), a2 = away * away - tiny
      if (a2 > r2) continue
      if (a2 > best && bt >= 0) {
        if (away < -tiny) continue
        let old = false
        for (let i = 0; i < extra && !old; i++) {
          const q = at + 6 + i * 6 + 3
          if (out[q] * nx + out[q + 1] * ny + out[q + 2] * nz > 0.87) { old = slotD[i] <= away - tiny; break }
        }
        if (old) continue
      }
      const part = closest(T, t * 9, px, py, pz), dx = px - CP[0], dy = py - CP[1], dz = pz - CP[2], e2 = dx * dx + dy * dy + dz * dz
      if (!(e2 <= r2)) continue
      if (e2 < best || bt < 0) {
        best = e2
        bt = t
        code = part
        bx = CP[0]
        by = CP[1]
        bz = CP[2]
      }
      // De frente y sobre la cara: candidato a segundo o tercer contacto, uno por dirección
      const n = l, h = dx * N[n] + dy * N[n + 1] + dz * N[n + 2]
      if (part !== 0 || h <= 0) continue
      let slot = -1
      for (let i = 0; i < extra; i++) {
        const q = at + 6 + i * 6 + 3
        if (out[q] * N[n] + out[q + 1] * N[n + 1] + out[q + 2] * N[n + 2] > 0.87) {
          slot = slotD[i] <= h ? -2 : i
          break
        }
      }
      if (slot === -2) continue
      if (slot < 0) {
        if (extra < CONTACTS - 1) slot = extra++
        else continue
      }
      slotD[slot] = h
      slotT[slot] = t
      const q = at + 6 + slot * 6
      out[q] = CP[0]
      out[q + 1] = CP[1]
      out[q + 2] = CP[2]
      out[q + 3] = N[n]
      out[q + 4] = N[n + 1]
      out[q + 5] = N[n + 2]
    }
  }
  if (bt < 0) return 0
  settle(N, bt * 21 + code * 3, px, py, pz, bx, by, bz, out, at)
  const dx = out[at + 3], dy = out[at + 4], dz = out[at + 5]
  // Los extra que repiten la dirección del primero sobran
  let count = 1
  WHICH[0] = bt
  for (let i = 0; i < extra; i++) {
    const q = at + 6 + i * 6
    if (out[q + 3] * dx + out[q + 4] * dy + out[q + 5] * dz > 0.87) continue
    if (count !== i + 1) for (let k = 0; k < 6; k++) out[at + count * 6 + k] = out[q + k]
    WHICH[count] = slotT[i]
    count++
  }
  return count
}

const NEAR = new Float64Array(256)
/** Lo que falta desde un punto hasta la caja de un nodo, al cuadrado. */
function boxAway(F: Float32Array, o: number, px: number, py: number, pz: number): number {
  let d2 = 0, d = F[o] - px
  if (d > 0) d2 += d * d
  else if ((d = px - F[o + 3]) > 0) d2 += d * d
  d = F[o + 1] - py
  if (d > 0) d2 += d * d
  else if ((d = py - F[o + 4]) > 0) d2 += d * d
  d = F[o + 2] - pz
  if (d > 0) d2 += d * d
  else if ((d = pz - F[o + 5]) > 0) d2 += d * d
  return d2
}
/**
 * El primer contacto de `contactsOf` y ninguno más, con la misma cuenta. Busca antes por la rama más cercana y deja las que ya no pueden mejorar lo que
 * tiene: en una malla tupida mira unos pocos triángulos en vez de todos los que caen a menos de `radius`.
 */
export function nearestOf(c: Walls, px: number, py: number, pz: number, radius: number, out: Float64Array, at: number): boolean {
  const F = c.tree.nodesF, I = c.tree.nodesI, T = c.tri, N = c.nrm
  let best = radius * radius, bt = -1, code = 0, bx = 0, by = 0, bz = 0, sp = 0
  STACK[0] = 0
  NEAR[sp++] = boxAway(F, 0, px, py, pz)
  while (sp) {
    if (NEAR[--sp] > best) continue
    const o = STACK[sp] * 8, count = I[o + 7]
    if (!count) {
      const a = I[o + 6], da = boxAway(F, a * 8, px, py, pz), db = boxAway(F, a * 8 + 8, px, py, pz), first = da <= db ? 0 : 1
      STACK[sp] = a + 1 - first
      NEAR[sp++] = first ? da : db
      STACK[sp] = a + first
      NEAR[sp++] = first ? db : da
      continue
    }
    for (let t = I[o + 6]; t < I[o + 6] + count; t++) {
      const part = closest(T, t * 9, px, py, pz), dx = px - CP[0], dy = py - CP[1], dz = pz - CP[2], e2 = dx * dx + dy * dy + dz * dz
      if (!(e2 < best || (e2 === best && bt < 0))) continue
      best = e2
      bt = t
      code = part
      bx = CP[0]
      by = CP[1]
      bz = CP[2]
    }
  }
  if (bt < 0) return false
  settle(N, bt * 21 + code * 3, px, py, pz, bx, by, bz, out, at)
  return true
}
/** Deja en `out` un punto de la superficie y hacia dónde queda fuera, y en DEPTH a qué distancia. `n`: la normal que decide el lado. */
function settle(N: Float64Array, n: number, px: number, py: number, pz: number, bx: number, by: number, bz: number, out: Float64Array, at: number): void {
  let dx = px - bx, dy = py - by, dz = pz - bz
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz), inside = dx * N[n] + dy * N[n + 1] + dz * N[n + 2] < 0
  DEPTH[0] = inside ? -l : l
  if (l > 1e-9) {
    const k = (inside ? -1 : 1) / l
    dx *= k
    dy *= k
    dz *= k
  } else {
    const k = 1 / (hypot(N[n], N[n + 1], N[n + 2]) || 1)
    dx = N[n] * k
    dy = N[n + 1] * k
    dz = N[n + 2] * k
  }
  out[at] = bx
  out[at + 1] = by
  out[at + 2] = bz
  out[at + 3] = dx
  out[at + 4] = dy
  out[at + 5] = dz
}

/** Muchos puntos de una vez. `Q`: cada punto y hasta dónde se mira desde él. Salen sus contactos (los que dice `count`, seis números cada uno), a qué distancia está el primero (negativa, dentro) y, si se pide, de qué triángulo es cada uno (`which`). */
export type ContactTask = { nodesF: Float32Array; nodesI: Int32Array; tri: Float64Array; nrm: Float64Array; Q: Float64Array; count: Uint8Array; out: Float64Array; depth: Float64Array; which?: Int32Array }
export function contacts({ nodesF, nodesI, tri, nrm, Q, count, out, depth, which }: ContactTask, from: number, to: number): void {
  const walls: Walls = { tree: { nodesF, nodesI }, tri, nrm }
  for (let i = from; i < to; i++) {
    count[i] = contactsOf(walls, Q[i * 4], Q[i * 4 + 1], Q[i * 4 + 2], Q[i * 4 + 3], out, i * 6 * CONTACTS)
    depth[i] = count[i] ? DEPTH[0] : Infinity
    if (which) for (let h = 0; h < count[i]; h++) which[i * CONTACTS + h] = WHICH[h]
  }
}
