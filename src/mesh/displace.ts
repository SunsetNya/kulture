// Relieve de verdad: mueve los vértices según una máscara, la misma gramática que usan las capas de los materiales.

import { type Vec3, m4, hypot } from "../math/vec.ts"
import type { Material } from "../core/doc.ts"
import { compileTexture } from "../tex/eval.ts"
import { type Shape, prepareShape } from "../tex/shape.ts"
import type { Layer } from "../tex/types.ts"
import { type FaceMask, maskVertices, vertexNormals } from "./edit.ts"
import { PolyMesh } from "./mesh.ts"

/** Una máscara lista para evaluarse en cualquier punto de una forma, en el mismo espacio que sus texturas. */
export function maskOn(on: Shape, mask: Layer["mask"]) {
  const material: Material = { id: "\u0000mascara", name: "", color: "#000000", metallic: 0, roughness: 1, emissive: "#000000", emissiveStrength: 0, opacity: 1, layers: [{ name: "relieve", mask, set: { height: 1 } } as Layer] }
  const prep = prepareShape(on, new Array(on.mesh.FM.reduce((a, s) => Math.max(a, s + 1), 1)).fill(material)), tex = compileTexture(prep), { tri } = on, T = prep.toTex, N = m4.normalMatrix(T)
  return {
    warnings: prep.warnings.map((w) => w.replace(/^La capa "relieve" de "[^"]*"/, "La máscara")),
    /** ¿Depende de qué cara es, además del punto? */
    byFace: prep.faceMasks.length > 0,
    tri,
    /** Valor en un punto del espacio local de la malla con la que se calculan las texturas. `t`, su triángulo. */
    at(x: number, y: number, z: number, nx: number, ny: number, nz: number, t: number): number {
      const a = N[0] * nx + N[4] * ny + N[8] * nz, b = N[1] * nx + N[5] * ny + N[9] * nz, c = N[2] * nx + N[6] * ny + N[10] * nz, l = hypot(a, b, c) || 1
      return tex.height(tri.triMaterial[t], T[0] * x + T[4] * y + T[8] * z + T[12], T[1] * x + T[5] * y + T[9] * z + T[13], T[2] * x + T[6] * y + T[10] * z + T[14], a / l, b / l, c / l, t)
    },
  }
}
/** Valor (0 a 1) de una máscara en cada vértice. `normals`: hacia dónde mira la superficie en cada uno. */
export function maskAtVertices(on: Shape, mask: Layer["mask"], normals: Float64Array): { values: Float64Array; warnings: string[] } {
  const field = maskOn(on, mask), nv = normals.length / 3, values = new Float64Array(nv), seen = new Uint16Array(nv), { triVert, positions } = field.tri
  for (let c = 0; c < triVert.length; c++) {
    const v = triVert[c]
    if (seen[v] && !field.byFace) continue
    values[v] += field.at(positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2], normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2], (c / 3) | 0)
    seen[v]++
  }
  // Con selecciones de caras, un vértice del borde toma la media de las caras que lo tocan
  if (field.byFace) for (let v = 0; v < values.length; v++) if (seen[v] > 1) values[v] /= seen[v]
  return { values, warnings: field.warnings }
}

export type Relief = {
  /** Metros que sale la superficie donde la máscara vale 1. */
  height: number
  /** Valor de la máscara que no se mueve. */
  mid: number
  /** Una dirección fija (de largo 1, en el espacio de la malla) en vez de hacia fuera. */
  direction?: Vec3
  only?: FaceMask
  /** Cuánto mide en el mundo un metro de la malla en cada eje: la altura es siempre la pedida. */
  scale?: Vec3
}
/** Empuja cada vértice según lo que vale la máscara en él. */
export function pushOut(mesh: PolyMesh, values: ArrayLike<number>, normals: Float64Array, { height, mid, direction, only, scale: s = [1, 1, 1] }: Relief): { mesh: PolyMesh; low: number; high: number } {
  const touch = only ? maskVertices(mesh, only) : null, P = new Float64Array(mesh.P)
  let low = Infinity, high = -Infinity
  for (let v = 0; v < mesh.nv; v++) {
    if (touch && !touch[v]) continue
    const h = (values[v] - mid) * height
    if (h < low) low = h
    if (h > high) high = h
    const n: Vec3 = direction ?? [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]]
    const k = h / (hypot(n[0] * s[0], n[1] * s[1], n[2] * s[2]) || 1)
    P[v * 3] += n[0] * k
    P[v * 3 + 1] += n[1] * k
    P[v * 3 + 2] += n[2] * k
  }
  return { mesh: new PolyMesh(P, mesh.FO, mesh.FV, mesh.FR, mesh.FM, mesh.regions), low, high }
}

/** Un relieve: un dibujo, lo que sale donde vale 1, el valor que no se mueve y, si se dice, dónde actúa. */
export type Bump = { mask: Layer["mask"]; height: number; mid: number; where?: Layer["mask"] }
/**
 * Da relieve a una malla. `on`: la forma en la que se lee la máscara (sus texturas); si no se ha movido de sitio, ella misma. Con varios relieves, se suman y
 * se empuja una sola vez, desde la forma lisa: así las paredes de una grieta no se echan unas encima de otras.
 */
export function displace(mesh: PolyMesh, on: Shape, o: Omit<Relief, "height" | "mid"> & { layers: readonly Bump[] }): { mesh: PolyMesh; low: number; high: number; warnings: string[] } {
  const normals = vertexNormals(mesh, o.only), total = new Float64Array(mesh.nv), warnings: string[] = []
  for (const l of o.layers) {
    const r = maskAtVertices(on, l.mask, normals), where = l.where === undefined ? null : maskAtVertices(on, l.where, normals)
    warnings.push(...r.warnings, ...(where?.warnings ?? []))
    for (let v = 0; v < total.length; v++) total[v] += (r.values[v] - l.mid) * l.height * (where ? where.values[v] : 1)
  }
  return { ...pushOut(mesh, total, normals, { ...o, height: 1, mid: 0 }), warnings }
}
