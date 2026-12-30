// Los triángulos de una malla, listos para dibujar. Una esquina es un vértice y hacia dónde mira la superficie ahí. Casi todas se repiten: en una
// superficie suave, los seis triángulos que rodean un vértice comparten la misma. Aquí cada una está una vez, y cada triángulo dice cuáles son las
// suyas: ocupan la tercera parte que escritas una detrás de otra, y posarlas cuesta cinco veces menos.
//
// Quien las quiera seguidas (nueve números por triángulo) las tiene en `positions` y `normals`: se despliegan al pedirlas y solo se guardan las últimas.
// Lo que recorra muchas mallas o mire puntos sueltos de una y otra debe leer `corner`, `P` y `N`.

import { onRest } from "../core/rest.ts"

/** Lo que pueden ocupar las listas desplegadas de todas las mallas. */
const ROOM = 48e6
const open = new Set<TriBuffers>()
let held = 0
onRest(() => { for (const t of open) t.fold(); open.clear(); held = 0 })

export class TriBuffers {
  /** Las tres esquinas de cada triángulo: su número entre las distintas. */
  readonly corner: Uint32Array
  /** De cada esquina distinta, de qué vértice de la malla sale… */
  readonly vert: Uint32Array
  /** …dónde está (tres números) */
  readonly P: Float32Array
  /** …y hacia dónde mira. */
  readonly N: Float32Array
  /** Cara original de cada triángulo. Es la misma lista en las versiones de una malla cortadas por las mismas diagonales. */
  readonly triFace: Uint32Array
  /** Ranura de material de cada triángulo. */
  readonly triMaterial: Uint16Array
  private flat: { positions?: Float32Array; normals?: Float32Array; triVert?: Uint32Array } = {}

  constructor(corner: Uint32Array, vert: Uint32Array, P: Float32Array, N: Float32Array, triFace: Uint32Array, triMaterial: Uint16Array) {
    this.corner = corner
    this.vert = vert
    this.P = P
    this.N = N
    this.triFace = triFace
    this.triMaterial = triMaterial
  }

  /** 9 números por triángulo (sin índices). */
  get positions(): Float32Array {
    return this.flat.positions ?? this.keep("positions", this.spread(this.P))
  }
  /** 9 números por triángulo: cada esquina lleva su normal. */
  get normals(): Float32Array {
    return this.flat.normals ?? this.keep("normals", this.spread(this.N))
  }
  /** Vértice de la malla del que sale cada esquina (3 por triángulo). */
  get triVert(): Uint32Array {
    if (this.flat.triVert) return this.flat.triVert
    const { corner, vert } = this, out = new Uint32Array(corner.length)
    for (let c = 0; c < out.length; c++) out[c] = vert[corner[c]]
    return this.keep("triVert", out)
  }
  private spread(from: Float32Array): Float32Array {
    const { corner } = this, out = new Float32Array(corner.length * 3)
    for (let c = 0, o = 0; c < corner.length; c++, o += 3) {
      const s = corner[c] * 3
      out[o] = from[s]
      out[o + 1] = from[s + 1]
      out[o + 2] = from[s + 2]
    }
    return out
  }
  private keep<T extends Float32Array | Uint32Array>(name: "positions" | "normals" | "triVert", list: T): T {
    this.flat = { ...this.flat, [name]: list }
    held += list.byteLength
    open.delete(this)
    open.add(this)
    for (const t of open) {
      if (held <= ROOM || t === this) break
      for (const l of Object.values(t.flat)) held -= l.byteLength
      t.flat = {}
      open.delete(t)
    }
    return list
  }

  /** Suelta las listas desplegadas. */
  fold(): void {
    this.flat = {}
  }

  /** Los mismos triángulos con sus esquinas en otro sitio. */
  moved(P: Float32Array, N: Float32Array): TriBuffers {
    return new TriBuffers(this.corner, this.vert, P, N, this.triFace, this.triMaterial)
  }
  /** Lo que ocupan, en bytes. */
  get bytes(): number {
    return [this.corner, this.vert, this.P, this.N, this.triFace, this.triMaterial].reduce((n, l) => n + l.byteLength, 0)
  }
}
