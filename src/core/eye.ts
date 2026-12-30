// Por dónde mira una cámara: su sitio, sus ejes y lo que abarca. Lo comparten el render, `look` y la comparación con una
// foto: los tres tienen que ver exactamente lo mismo.

import { type Vec3, aimEuler, boxSize, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, isShown, worldBox, worldMatrix } from "./doc.ts"
import { lensTangents } from "./scene.ts"

export type Eye = {
  /** Posición y ejes unitarios en el mundo: derecha, arriba y hacia DELANTE (a donde mira). */
  eye: Vec3
  right: Vec3
  up: Vec3
  forward: Vec3
  /** Con perspectiva, tan del semiángulo horizontal y vertical. En ortográfica, media anchura y media altura en metros. */
  tanX: number
  tanY: number
  ortho: boolean
  /** Lo que la lente dobla las rectas (`bent`). Sin nada, una lente perfecta. */
  bend?: Bend
}
/** Los dos números con los que una lente dobla las rectas: lo que debería caer a q del centro (en focales) cae a q · (1 + k1·q² + k2·q⁴). k1 negativo, barril: las de acción y los ojos de pez. */
export type Bend = readonly [k1: number, k2: number]
/** Por cuánto se multiplica lo que está a √q2 del centro para saber dónde cae con esa lente. */
export const bent = (b: Bend | undefined, q2: number): number => (b ? 1 + q2 * (b[0] + q2 * b[1]) : 1)
/** Lo contrario: por cuánto se multiplica lo que ha caído a √r2 del centro para saber de dónde viene. Gemela de `unbent` en scene.wgsl. */
export function unbent(b: Bend | undefined, r2: number): number {
  if (!b || r2 < 1e-12) return 1
  const r = Math.sqrt(r2)
  let q = r
  for (let i = 0; i < 6; i++) { const s = q * q; q -= (q * (1 + s * (b[0] + s * b[1])) - r) / Math.max(0.05, 1 + s * (3 * b[0] + 5 * s * b[1])) }
  return q / r
}

/** Media anchura y media altura de lo que abarca una cámara ortográfica. `size`: los metros del lado mayor de la imagen. */
export const orthoHalf = (size: number, aspect: number): { tanX: number; tanY: number } => (aspect >= 1 ? { tanX: size / 2, tanY: size / 2 / aspect } : { tanX: (size / 2) * aspect, tanY: size / 2 })

/** La proporción (ancho / alto) de lo que se ve por una cámara: la de su foto, si tiene, o la de la escena. */
export const aspectOf = (state: State, o: Obj | null | undefined): number => (o?.camera?.photo ? o.camera.photo.pixels[0] / o.camera.photo.pixels[1] : state.scene.aspect)

/** Lo que se retrata si no se dice nada: todo lo visible menos los suelos y paredes, láminas mucho mayores que lo demás. */
export function portrayed(state: State): Obj[] {
  const all = [...state.objects.values()].filter((o) => o.kind === "mesh" && isShown(state, o)).map((o) => ({ o, size: boxSize(worldBox(state, o)) }))
  const flat = (s: Vec3): boolean => Math.min(...s) < Math.max(...s) * 0.02
  const largest = Math.max(0, ...all.filter((x) => !flat(x.size)).map((x) => Math.max(...x.size)))
  const out = all.filter((x) => !(largest && flat(x.size) && Math.max(...x.size) > largest * 1.5))
  if (all.length) return (out.length ? out : all).map((x) => x.o)
  // Sin mallas, se retrata el humo o la nube
  return [...state.objects.values()].filter((o) => o.volume && isShown(state, o))
}

/** La mirada de una cámara de la escena para una imagen de esa proporción (ancho / alto). */
export function eyeOf(state: State, o: Obj, aspect: number): Eye {
  const w = worldMatrix(state, o), c = o.camera!
  return {
    eye: [w[12], w[13], w[14]], right: v3.norm([w[0], w[1], w[2]]), up: v3.norm([w[4], w[5], w[6]]), forward: v3.norm([-w[8], -w[9], -w[10]]),
    ...(c.ortho ? orthoHalf(c.ortho, aspect) : lensTangents(c.lens, aspect)), ortho: !!c.ortho, ...(c.bend && !c.ortho ? { bend: c.bend } : {}),
  }
}

/** La mirada de quien está en un sitio y mira a otro, sin que haya una cámara en la escena. */
export function eyeAt(eye: Vec3, aim: Vec3, lens: number, aspect: number): Eye {
  const w = m4.rotationEuler(aimEuler(eye, aim))
  return { eye, right: [w[0], w[1], w[2]], up: [w[4], w[5], w[6]], forward: [-w[8], -w[9], -w[10]], ...lensTangents(lens, aspect), ortho: false }
}

/** Un punto del mundo en la imagen, de 0 a 1 desde la esquina de arriba a la izquierda, y a qué distancia por delante del ojo está. */
export function onImage(e: Eye, p: Vec3): [number, number, number] {
  const d = v3.sub(p, e.eye), z = v3.dot(d, e.forward), k = e.ortho ? 1 : z, a = v3.dot(d, e.right) / k, b = v3.dot(d, e.up) / k, m = bent(e.bend, a * a + b * b)
  return [0.5 + (a * m) / (2 * e.tanX), 0.5 - (b * m) / (2 * e.tanY), z]
}
/** El punto del mundo que está a esa distancia por delante del ojo y cae en ese sitio de la imagen (0 a 1). */
export function fromImage(e: Eye, x: number, y: number, z: number): Vec3 {
  const u = (x - 0.5) * 2 * e.tanX, v = (0.5 - y) * 2 * e.tanY, k = (e.ortho ? 1 : z) * unbent(e.bend, u * u + v * v), a = u * k, b = v * k
  return [0, 1, 2].map((i) => e.eye[i] + e.forward[i] * z + e.right[i] * a + e.up[i] * b) as Vec3
}
