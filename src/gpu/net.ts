// El sombreador de las capas de la red que quita el ruido (denoise.ts): convoluciones de 3×3 sobre tensores de cuatro en cuatro canales.
//
// Lo que tarda una convolución en la tarjeta no son las cuentas, es ir a la memoria a por lo que multiplica. Por eso cada invocación hace
// un bloque de 4×4 píxeles: lee 6×6 píxeles y nueve matrices, y con eso saca 144 productos, en vez de leer todo otra vez para cada píxel.
// Y sin bucles por dentro, para que el compilador lo deje en registros: por eso el texto se escribe aquí y no a mano. Hacerlo píxel a
// píxel, con los mismos números, tarda unas nueve veces más.
//
// Un tensor guarda primero todo su primer grupo de cuatro canales, fila a fila; luego el segundo. Los pesos van por salida, por entrada
// y por sitio. Al ampliar al doble, los nueve sitios caen en solo 2×2 píxeles de la entrada pequeña: sus pesos ya vienen sumados.

/** Lado del bloque de píxeles que hace cada invocación, y del grupo de invocaciones. */
const SIDE = 4, GROUP = 8
/** Los píxeles que abarca cada grupo de trabajo. */
export const REACH = SIDE * GROUP

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)
const SPOTS = range(SIDE).flatMap((j) => range(SIDE).map((i) => [i, j] as const))

/**
 * De los nueve pesos de cada píxel de salida (par o impar en cada sentido), cuáles caen en cada uno de los 2×2 píxeles de la entrada
 * pequeña: [píxel de salida][píxel de entrada] → sitios del 3×3.
 */
export const MERGED: number[][][] = range(4).map((out) => range(4).map((from) => range(9).filter((k) => {
  const spot = (odd: number, d: number): number => ((odd + d + 1) >> 1) - odd
  return spot(out & 1, k % 3) === (from & 1) && spot(out >> 1, Math.floor(k / 3)) === from >> 1
})))

/** El texto del sombreador. `V` y `M` son vec4 y mat4x4 de 16 o de 32 bits según la tarjeta: los define quien lo compila. */
export function layerShader(): string {
  const n = SIDE + 2, out: string[] = [], say = (...lines: string[]): void => void out.push(...lines)
  /** Suma a cada píxel del bloque lo que viene de una entrada a su mismo tamaño. */
  const plain = (from: "A" | "B", count: string): void => {
    say("    let plane = C.w * C.h;")
    for (const r of range(n)) say(`    var row${r} = cy${r} * C.w;`)
    say(`    for (var i = 0u; i < ${count}; i++) {`)
    for (const r of range(n)) say(...range(n).map((c) => `      let p${r}${c} = ${from}[row${r} + cx${c}] * m${r}${c};`), `      row${r} += plane;`)
    for (const k of range(9)) say(`      let k${k} = K[at + ${k}u];`)
    for (const [i, j] of SPOTS) say(`      s${j}${i} += ${range(9).map((k) => `k${k} * p${j + Math.floor(k / 3)}${i + (k % 3)}`).join(" + ")};`)
    say("      at += 9u;", "    }")
  }
  say(
    "struct Conv {",
    "  w: u32, h: u32,       // tamaño de la salida de la convolución (antes de reducir)",
    "  a4: u32, b4: u32,     // grupos de 4 canales de cada entrada (la segunda se pega detrás de la primera)",
    "  o4: u32, mode: u32,   // 1 = la entrada A tiene la mitad de tamaño y se amplía; 2 = quedarse con el máximo de cada 2×2",
    "  weights: u32, bias: u32,",
    "}",
    "@group(0) @binding(0) var<uniform> C: Conv;",
    "@group(0) @binding(1) var<storage, read> A: array<V>;",
    "@group(0) @binding(2) var<storage, read> B: array<V>;",
    "@group(0) @binding(3) var<storage, read> K: array<M>;",
    "@group(0) @binding(4) var<storage, read> bias: array<V>;",
    "@group(0) @binding(5) var<storage, read_write> O: array<V>;",
    "",
    `@compute @workgroup_size(${GROUP}, ${GROUP}, 1)`,
    "fn layer(@builtin(global_invocation_id) id: vec3u) {",
    "  let W = i32(C.w);",
    "  let H = i32(C.h);",
    `  let x = i32(id.x) * ${SIDE};`,
    `  let y = i32(id.y) * ${SIDE};`,
    "  if (x >= W || y >= H) { return; }",
    "  // Fuera de la imagen hay ceros: se lee un sitio que sí existe y se multiplica por cero",
  )
  for (const [v, top] of [["x", "W"], ["y", "H"]]) for (const c of range(n)) say(`  let ${v}${c} = ${v} + ${c - 1};`, `  let m${v}${c} = select(0.0, 1.0, ${v}${c} >= 0 && ${v}${c} < ${top});`, `  let c${v}${c} = u32(clamp(${v}${c}, 0, ${top} - 1));`)
  for (const r of range(n)) for (const c of range(n)) say(`  let m${r}${c} = V(vec4f(mx${c} * my${r}));`)
  say("  let start = bias[C.bias + id.z];", ...SPOTS.map(([i, j]) => `  var s${j}${i} = start;`))
  say("  let up = (C.mode & 1u) != 0u;", "  var at = C.weights + id.z * (select(9u, 16u, up) * C.a4 + 9u * C.b4);", "  if (!up) {")
  plain("A", "C.a4")
  // De la entrada pequeña, los píxeles distintos que se ven: uno por cada dos, y los de los bordes
  const seen = [0, ...range(SIDE / 2).map((q) => 1 + 2 * q), SIDE + 1]
  say("  } else {", "    let wide = C.w >> 1u;", "    let plane = wide * (C.h >> 1u);")
  seen.forEach((r, q) => say(`    var row${q} = (cy${r} >> 1u) * wide;`, `    let ax${q} = cx${r} >> 1u;`))
  say("    for (var i = 0u; i < C.a4; i++) {")
  seen.forEach((r, q) => say(...seen.map((c, z) => `      let p${q}${z} = A[row${q} + ax${z}] * m${r}${c};`), `      row${q} += plane;`))
  for (const k of range(16)) say(`      let k${k} = K[at + ${k}u];`)
  for (const [i, j] of SPOTS) say(`      s${j}${i} += ${range(4).map((f) => `k${((j & 1) * 2 + (i & 1)) * 4 + f} * p${(j >> 1) + (j & 1) + (f >> 1)}${(i >> 1) + (i & 1) + (f & 1)}`).join(" + ")};`)
  say("      at += 16u;", "    }", "  }", "  if (C.b4 > 0u) {")
  plain("B", "C.b4")
  say("  }", "  let zero = V(0.0);", "  if ((C.mode & 2u) != 0u) {", "    let w = C.w >> 1u;", "    let h = C.h >> 1u;", "    let u = u32(x) >> 1u;", "    let v = u32(y) >> 1u;")
  for (const j of range(SIDE / 2)) for (const i of range(SIDE / 2)) say(`    if (u + ${i}u < w && v + ${j}u < h) { O[(id.z * h + v + ${j}u) * w + u + ${i}u] = max(max(max(s${2 * j}${2 * i}, s${2 * j}${2 * i + 1}), max(s${2 * j + 1}${2 * i}, s${2 * j + 1}${2 * i + 1})), zero); }`)
  say("  } else {", "    let to = (id.z * C.h + u32(y)) * C.w + u32(x);")
  for (const [i, j] of SPOTS) say(`    if (x + ${i} < W && y + ${j} < H) { O[to + ${j}u * C.w + ${i}u] = max(s${j}${i}, zero); }`)
  say("  }", "}")
  return out.join("\n")
}
