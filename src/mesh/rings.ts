// Tapas de varios contornos a la vez: el corte de un tubo son dos, uno dentro de otro, y lo que hay que tapar es la corona, no los dos discos.

import { fillRim } from "./planar.ts"

type P2 = [number, number]
const area2 = (l: readonly P2[]): number => l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - p[1] * q[0] }, 0) / 2

/** ¿Está un contorno dentro de otro? Que la mayoría de sus puntos lo estén: pueden tocarse. */
function inside(a: readonly P2[], b: readonly P2[]): boolean {
  let yes = 0
  for (const p of a) {
    let k = false
    for (let i = 0, j = b.length - 1; i < b.length; j = i++) if (b[i][1] > p[1] !== b[j][1] > p[1] && p[0] < ((b[j][0] - b[i][0]) * (p[1] - b[i][1])) / (b[j][1] - b[i][1]) + b[i][0]) k = !k
    if (k) yes++
  }
  return yes * 2 > a.length
}

/** De unos contornos de un plano, cada uno recorrido como la cara que lo tapa: cuáles son agujeros (van al revés) y de quién, el más ajustado que los rodea. */
export function nested(loops: readonly (readonly P2[])[]): Map<number, number[]> {
  const size = loops.map((l) => area2(l)), out = new Map<number, number[]>()
  size.forEach((s, i) => {
    if (!(s < 0)) return
    let home = -1
    size.forEach((t, j) => { if (t > -s && (home < 0 || t < size[home]) && inside(loops[i], loops[j])) home = j })
    if (home >= 0) out.set(home, [...(out.get(home) ?? []), i])
  })
  return out
}

/** Las caras de un contorno con sus agujeros. Una cara no puede tenerlos: se parte en las que hagan falta. null si se cruzan. */
export function ringed(outer: readonly number[], holes: readonly (readonly number[])[], at: (v: number) => P2): number[][] | null {
  return fillRim([outer, ...holes].flatMap((l) => l.map((v, i) => [v, l[(i + 1) % l.length]] as const)), at)
}

/** Lo que tapa todos esos contornos: los que rodean a otros, sin lo de dentro; los demás, una cara cada uno. */
export function capped(loops: readonly number[][], at: (v: number) => P2): number[][] {
  if (loops.length < 2) return [...loops]
  const homes = nested(loops.map((l) => l.map(at))), used = new Set([...homes.values()].flat()), out: number[][] = []
  loops.forEach((l, i) => {
    if (used.has(i)) return
    const holes = homes.get(i), faces = holes && ringed(l, holes.map((h) => loops[h]), at)
    if (faces) out.push(...faces)
    else out.push(l, ...(holes ?? []).map((h) => loops[h]))
  })
  return out
}
