// Tablas de color .cube: las leen y las escriben todos los programas de montaje y retoque.

import { KultureError } from "../core/errors.ts"

/** `size` pasos por lado. `flat`: una curva por canal en vez de un cubo. El rojo es el que más corre. */
export type Table = { readonly size: number; readonly flat: boolean; readonly data: Float32Array; readonly min: readonly number[]; readonly max: readonly number[]; readonly title?: string }

export function readCube(text: string, file: string): Table {
  const bad = (why: string): never => { throw new KultureError("bad_file", `"${file}" no es una tabla .cube que se entienda: ${why}.`, { hint: "Vale la que guarda DaVinci Resolve, Photoshop o Kulture." }) }
  let size = 0, flat = false, title: string | undefined, n = 0, data = new Float32Array(0)
  let min = [0, 0, 0], max = [1, 1, 1]
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line[0] === "#") continue
    if (/^[A-Z]/i.test(line)) {
      const [key, ...rest] = line.split(/\s+/), v = rest.map(Number)
      if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "")
      else if (key === "LUT_3D_SIZE" || key === "LUT_1D_SIZE") {
        if (size) bad("lleva dos tablas")
        flat = key === "LUT_1D_SIZE"
        size = v[0]
        if (!Number.isInteger(size) || size < 2 || size > (flat ? 65536 : 129)) bad(`dice que mide ${rest[0]}`)
        data = new Float32Array((flat ? size : size ** 3) * 3)
      } else if (key === "DOMAIN_MIN") min = v
      else if (key === "DOMAIN_MAX") max = v
      else if (key === "LUT_3D_INPUT_RANGE" || key === "LUT_1D_INPUT_RANGE") (min = [v[0], v[0], v[0]]), (max = [v[1], v[1], v[1]])
      continue
    }
    if (!size) bad("empieza a dar colores sin decir cuánto mide")
    const v = line.split(/\s+/).map(Number)
    if (v.length !== 3 || !v.every(Number.isFinite)) bad(`una línea dice «${line.slice(0, 30)}»`)
    if (n < data.length) data.set(v, n)
    n += 3
  }
  if (!size) bad("no dice cuánto mide")
  if (n !== data.length) bad(`debería traer ${data.length / 3} colores y trae ${n / 3}`)
  if ([...min, ...max].length !== 6 || !min.every((v, i) => max[i] > v)) bad("los límites no son tres números de menor a mayor")
  return { size, flat, data, min, max, ...(title ? { title } : {}) }
}
/** Una tabla de `size` pasos con lo que hace una función a cada color. */
export function makeCube(size: number, f: (c: Float64Array) => void, title: string): string {
  const out = [`TITLE "${title.replace(/["\r\n]/g, "")}"`, `LUT_3D_SIZE ${size}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"], c = new Float64Array(3)
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    c[0] = r / (size - 1); c[1] = g / (size - 1); c[2] = b / (size - 1)
    f(c)
    out.push([...c].map((v) => Number(v.toFixed(6))).join(" "))
  }
  return `${out.join("\n")}\n`
}
