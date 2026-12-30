// Matemáticas mínimas de Kulture. Convenciones (las mismas que Blender):
// metros, mano derecha, Z arriba, -Y es el frente del modelo, +X su derecha. Ángulos en grados en la API.
// Matrices 4x4 en orden de columnas (column-major), como glTF y three.js.

export type Vec3 = [number, number, number]
export type Mat4 = number[] // 16 números, column-major

export const DEG = Math.PI / 180

/** Lo mismo que Math.hypot, hasta el último bit, en la sexta parte de tiempo: la suya vale para cualquier número de números. */
export function hypot(a: number, b: number, c: number): number {
  a = Math.abs(a)
  b = Math.abs(b)
  c = Math.abs(c)
  const most = Math.max(Math.max(a, b), c)
  if (!(most > 0 && most < Infinity)) return a === Infinity || b === Infinity || c === Infinity ? Infinity : most
  // Suma compensada (Kahan), como la hace el motor de JavaScript
  const x = a / most, y = b / most, z = c / most, x2 = x * x, y2 = y * y, sum = x2 + y2
  return Math.sqrt(sum + (z * z - (sum - x2 - y2))) * most
}
export function hypot2(a: number, b: number): number {
  a = Math.abs(a)
  b = Math.abs(b)
  const most = Math.max(a, b)
  if (!(most > 0 && most < Infinity)) return a === Infinity || b === Infinity ? Infinity : most
  const x = a / most, y = b / most
  return Math.sqrt(x * x + y * y) * most
}

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3): number => hypot(a[0], a[1], a[2]),
  dist: (a: Vec3, b: Vec3): number => hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  norm: (a: Vec3): Vec3 => {
    const l = hypot(a[0], a[1], a[2])
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
  neg: (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]],
  min: (a: Vec3, b: Vec3): Vec3 => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
  max: (a: Vec3, b: Vec3): Vec3 => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
}

export const m4 = {
  identity: (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],

  mul(a: Mat4, b: Mat4): Mat4 {
    const o = new Array(16)
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
      }
    }
    return o
  },

  translation: (t: Vec3): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1],
  scaling: (s: Vec3): Mat4 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1],

  /** Rotación de Euler XYZ en grados (se aplica X, luego Y, luego Z, como Blender por defecto). */
  rotationEuler(r: Vec3): Mat4 {
    const [x, y, z] = [r[0] * DEG, r[1] * DEG, r[2] * DEG]
    const cx = Math.cos(x), sx = Math.sin(x)
    const cy = Math.cos(y), sy = Math.sin(y)
    const cz = Math.cos(z), sz = Math.sin(z)
    // R = Rz * Ry * Rx
    return [
      cz * cy, sz * cy, -sy, 0,
      cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx, 0,
      cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx, 0,
      0, 0, 0, 1,
    ]
  },

  /** Rotación de `grados` alrededor de un eje cualquiera (normalizado dentro). */
  rotationAxis(axis: Vec3, grados: number): Mat4 {
    const [x, y, z] = v3.norm(axis)
    const a = grados * DEG
    const c = Math.cos(a), s = Math.sin(a), t = 1 - c
    return [
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1,
    ]
  },

  /** Matriz de un objeto: traslación * rotación * escala. */
  compose: (t: Vec3, r: Vec3, s: Vec3): Mat4 =>
    m4.mul(m4.translation(t), m4.mul(m4.rotationEuler(r), m4.scaling(s))),

  point(m: Mat4, p: Vec3): Vec3 {
    return [
      m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ]
  },

  /** Transforma una dirección (sin traslación). Para normales con escala no uniforme usa normalMatrix. */
  dir(m: Mat4, d: Vec3): Vec3 {
    return [
      m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
      m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
      m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
    ]
  },

  /**
   * Matriz para transformar NORMALES: la traspuesta de la inversa de la parte 3x3 (en una Mat4, sin traslación).
   * Con escala no uniforme, m4.dir tuerce las normales; esta no. El resultado hay que normalizarlo.
   * Si la matriz refleja (determinante negativo), además hay que invertir el orden de las esquinas del triángulo.
   */
  normalMatrix(m: Mat4): Mat4 {
    // Parte 3x3 por filas: (a d g | b e h | c f i); las columnas de la Mat4 son (a b c), (d e f), (g h i)
    const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10]
    // Matriz de cofactores C; la traspuesta de la inversa es C / det
    const c00 = e * i - h * f, c01 = h * c - b * i, c02 = b * f - e * c
    const c10 = g * f - d * i, c11 = a * i - g * c, c12 = d * c - a * f
    const c20 = d * h - g * e, c21 = g * b - a * h, c22 = a * e - d * b
    const det = a * c00 + d * c01 + g * c02
    const k = Math.abs(det) < 1e-300 ? 1 : 1 / det
    return [c00 * k, c10 * k, c20 * k, 0, c01 * k, c11 * k, c21 * k, 0, c02 * k, c12 * k, c22 * k, 0, 0, 0, 0, 1]
  },

  /** Determinante de la parte 3x3 (negativo si la matriz refleja). */
  det3(m: Mat4): number {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
  },

  invert(m: Mat4): Mat4 {
    const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10
    const b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11
    const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30
    const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31
    const b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06
    // Lo que no se puede deshacer se mide contra su propio tamaño: algo de una micra no es algo aplastado
    const size = Math.max(Math.abs(a00), Math.abs(a01), Math.abs(a02), Math.abs(a10), Math.abs(a11), Math.abs(a12), Math.abs(a20), Math.abs(a21), Math.abs(a22))
    if (!(Math.abs(det) > 1e-18 * size * size * size)) return m4.identity()
    det = 1 / det
    return [
      (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det,
      (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
      (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det,
      (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
      (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det,
      (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
      (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det,
      (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
    ]
  },

  /** Cámara: mira desde `eye` hacia `target` con `up` como arriba. Devuelve la matriz de vista. */
  lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
    const f = v3.norm(v3.sub(target, eye))
    let s = v3.norm(v3.cross(f, up))
    if (v3.len(s) < 1e-9) s = v3.norm(v3.cross(f, [0, 1, 0]))
    const u = v3.cross(s, f)
    return [
      s[0], u[0], -f[0], 0,
      s[1], u[1], -f[1], 0,
      s[2], u[2], -f[2], 0,
      -v3.dot(s, eye), -v3.dot(u, eye), v3.dot(f, eye), 1,
    ]
  },

  perspective(fovYGrados: number, aspect: number, near: number, far: number): Mat4 {
    const f = 1 / Math.tan((fovYGrados * DEG) / 2)
    return [
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) / (near - far), -1,
      0, 0, (2 * far * near) / (near - far), 0,
    ]
  },

  /** Ángulos de Euler XYZ en grados de la parte de rotación de una matriz (la inversa de rotationEuler). Ignora la escala. */
  toEuler(m: Mat4): Vec3 {
    // Se quita la escala normalizando las columnas
    const lx = hypot(m[0], m[1], m[2]) || 1, ly = hypot(m[4], m[5], m[6]) || 1, lz = hypot(m[8], m[9], m[10]) || 1
    const m0 = m[0] / lx, m1 = m[1] / lx, m2 = m[2] / lx
    const m4_ = m[4] / ly, m5 = m[5] / ly, m6 = m[6] / ly
    const m10 = m[10] / lz
    // Con la tangente y no con el seno: cerca de los 90° el seno apenas cambia y se perderían centésimas de grado
    const cy = hypot2(m0, m1), y = Math.atan2(-m2, cy) / DEG
    // Mirando justo por el eje Y local: X y Z se confunden; se deja Z en 0
    if (cy < 1e-7) return [Math.atan2(m4_ * Math.sign(-m2), m5) / DEG, y, 0]
    return [Math.atan2(m6, m10) / DEG, y, Math.atan2(m1, m0) / DEG]
  },

  /** Posición, giro en grados y escala de una matriz: lo contrario de `compose`. Si refleja, la escala de X sale negativa. */
  decompose(m: Mat4): { t: Vec3; r: Vec3; s: Vec3 } {
    const x = hypot(m[0], m[1], m[2]) * (m4.det3(m) < 0 ? -1 : 1), y = hypot(m[4], m[5], m[6]), z = hypot(m[8], m[9], m[10]), i = 1 / (x || 1), j = 1 / (y || 1), k = 1 / (z || 1)
    return { t: [m[12], m[13], m[14]], r: m4.toEuler([m[0] * i, m[1] * i, m[2] * i, 0, m[4] * j, m[5] * j, m[6] * j, 0, m[8] * k, m[9] * k, m[10] * k, 0, 0, 0, 0, 1]), s: [x, y, z] }
  },

  orthographic(halfW: number, halfH: number, near: number, far: number): Mat4 {
    return [
      1 / halfW, 0, 0, 0,
      0, 1 / halfH, 0, 0,
      0, 0, -2 / (far - near), 0,
      0, 0, -(far + near) / (far - near), 1,
    ]
  },
}

let grain = 1000
/** Redondea para las respuestas a la IA: milímetros bastan y ahorran tokens. */
export const r3 = (n: number): number => Math.round(n * grain) / grain
/** Una separación entre superficies: décimas de milímetro, y si es más pequeña que un milímetro, micras. En un guion, como lo demás. */
export const fine = (n: number): number => { const g = Math.max(grain, Math.abs(n) < 1e-3 ? 1e6 : 1e4); return Math.round(n * g) / g }
/** Lo que pregunta un guion es para hacer cuentas, no para leerlo: aquí dentro las respuestas llevan nueve decimales. */
export const precisely = <T>(f: () => T): T => rounded(1e9, f)
/** Y lo que no es para esas cuentas, aunque toque hacerlo en mitad de una, con milímetros. */
export const legibly = <T>(f: () => T): T => rounded(1000, f)
function rounded<T>(to: number, f: () => T): T {
  const was = grain
  grain = to
  try {
    return f()
  } finally {
    grain = was
  }
}
export const rv = (v: Vec3): Vec3 => [r3(v[0]), r3(v[1]), r3(v[2])]
/** Cuatro cifras significativas: las áreas y los volúmenes de piezas pequeñas no caben en milímetros. */
export const sig = (x: number): number => Number(x.toPrecision(4))

export type Box = { min: Vec3; max: Vec3 }
export const emptyBox = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] })
export const boxValid = (b: Box): boolean => b.min[0] <= b.max[0]
export const boxSize = (b: Box): Vec3 => (boxValid(b) ? v3.sub(b.max, b.min) : [0, 0, 0])
export const boxCenter = (b: Box): Vec3 => (boxValid(b) ? v3.scale(v3.add(b.min, b.max), 0.5) : [0, 0, 0])
export function boxGrow(b: Box, p: Vec3): void {
  if (p[0] < b.min[0]) b.min[0] = p[0]
  if (p[1] < b.min[1]) b.min[1] = p[1]
  if (p[2] < b.min[2]) b.min[2] = p[2]
  if (p[0] > b.max[0]) b.max[0] = p[0]
  if (p[1] > b.max[1]) b.max[1] = p[1]
  if (p[2] > b.max[2]) b.max[2] = p[2]
}
export function boxUnion(a: Box, b: Box): Box {
  if (!boxValid(a)) return { min: [...b.min], max: [...b.max] }
  if (!boxValid(b)) return { min: [...a.min], max: [...a.max] }
  return { min: v3.min(a.min, b.min), max: v3.max(a.max, b.max) }
}


/**
 * Rotación (Euler XYZ en grados) de algo que «mira»: su -Z local apunta de `from` a `to` y su +Y local queda lo
 * más arriba posible (convención de Blender para cámaras y luces). `roll` lo gira sobre su eje de mirada.
 */
export function aimEuler(from: Vec3, to: Vec3, roll = 0): Vec3 {
  let z = v3.norm(v3.sub(from, to))
  if (v3.len(z) < 1e-9) z = [0, -1, 0]
  let x = v3.cross([0, 0, 1], z)
  // Mirando en vertical no hay «arriba» único: el +Y local se alinea con el +Y del mundo
  x = v3.len(x) < 1e-6 ? v3.norm(v3.cross([0, 1, 0], z)) : v3.norm(x)
  let y = v3.cross(z, x)
  if (roll) {
    const c = Math.cos(roll * DEG), s = Math.sin(roll * DEG)
    const x2: Vec3 = [x[0] * c + y[0] * s, x[1] * c + y[1] * s, x[2] * c + y[2] * s]
    y = [y[0] * c - x[0] * s, y[1] * c - x[1] * s, y[2] * c - x[2] * s]
    x = x2
  }
  return m4.toEuler([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1])
}
