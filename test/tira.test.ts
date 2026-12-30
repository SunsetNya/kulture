// El orden en que se hacen los fotogramas de un vídeo cuando cada uno se limpia con los de alrededor: qué se traza, qué se junta y cuándo.

import { test } from "node:test"
import assert from "./asegura.ts"
import { REACHES, Strip, aroundOf, cycleOf, keptBy, windowOf } from "../src/video/strip.ts"

const CYCLE = cycleOf(REACHES[0])

/** Una tarjeta de mentira: recuerda los fotogramas justos, como la de verdad (ocho trazados y cinco limpios, si cabe todo), y protesta si se le pide otro. */
function fake(span: [number, number], jumps: number[] = [], how = REACHES[0]) {
  const traced: number[] = [], joined: number[] = [], kept = new Set<number>(), clean = new Set<number>(), windows = new Map<number, number[]>()
  const strip = new Strip<number>(span, {
    async take(at, since) {
      assert.ok(at >= span[0] && at <= span[1], `${at} está fuera del trozo`)
      traced.push(at)
      for (const k of kept) if (k <= at - keptBy(how) || k >= at) kept.delete(k)
      kept.add(at)
      assert.equal(since, Math.max(span[0], ...jumps.filter((k) => k < at)), `el ${at} dice que la luz es la misma desde el ${since}`)
      return jumps.includes(at)
    },
    async join(at, window) {
      for (const k of window) assert.ok(kept.has(k), `para juntar ${at} falta ${k}`)
      assert.ok(window.includes(at) && !jumps.some((j) => window[0] < j && window.at(-1)! >= j), `el ${at} se junta con otra luz: ${window}`)
      windows.set(at, window)
      joined.push(at)
      for (const k of clean) if (k <= at - (2 * how.settle + 1) || k >= at) clean.delete(k)
      clean.add(at)
    },
    async show(at, around) {
      for (const k of around) assert.ok(clean.has(k) && kept.has(k), `para acabar ${at} falta ${k}`)
      assert.ok(!jumps.some((j) => around[0] < j && around.at(-1)! >= j), `el ${at} se asienta con otra luz: ${around}`)
      return at
    },
  }, how)
  return { strip, traced, joined, windows }
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

test("un trozo entero: cada fotograma se traza y se junta una sola vez, y sale cinco después", async () => {
  for (const [a, b] of [[0, 30], [7, 13], [4, 8], [3, 3], [10, 19]] as [number, number][]) {
    const { strip, traced, joined } = fake([a, b])
    for (let t = a; t <= b; t++) {
      assert.equal(await strip.get(t), t)
      assert.ok(traced.at(-1)! <= Math.min(b, Math.max(t + 5, a + CYCLE - 1)), `para el ${t} ha trazado hasta el ${traced.at(-1)}`)
    }
    assert.deepEqual(traced, range(a, b))
    assert.deepEqual(joined, range(a, b))
  }
})

test("la ventana es siempre de siete, también en los extremos, y con ella a cada píxel le tocan las siete tandas de muestras", () => {
  for (const t of range(5, 25)) {
    const w = windowOf(t, [5, 25])
    assert.equal(w.length, CYCLE)
    assert.ok(w.includes(t) && w[0] >= 5 && w.at(-1)! <= 25)
    assert.equal(new Set(w.map((k) => (k - 5) % CYCLE)).size, CYCLE)
  }
  assert.deepEqual(windowOf(2, [1, 4]), [1, 2, 3, 4])
  assert.deepEqual([aroundOf(1, [1, 9]), aroundOf(5, [1, 9]), aroundOf(9, [1, 9])], [[1, 2, 3], [3, 4, 5, 6, 7], [7, 8, 9]])
})

test("retomar por la mitad o repetir uno suelto: se trazan los vecinos que hacen falta y ninguno más", async () => {
  const one = fake([0, 50])
  await one.strip.get(20)
  assert.deepEqual(one.traced, range(15, 25))
  assert.deepEqual(one.joined, range(18, 22))
  // Seguir por el de al lado no repite nada; saltarse unos pocos ya hechos tampoco
  await one.strip.get(21)
  await one.strip.get(24)
  assert.deepEqual(one.traced, range(15, 29))
  // Saltar lejos: se empieza otra vez, sin trazar los de en medio
  await one.strip.get(45)
  assert.deepEqual(one.traced.slice(15), range(40, 50))
  const last = fake([0, 50])
  await last.strip.get(50)
  assert.deepEqual(last.traced, range(44, 50))
})

test("adelantar el siguiente mientras se acaba uno: sale lo mismo, nada se repite, y lo que falle se dice al pedirlo", async () => {
  const { strip, traced, joined } = fake([0, 20])
  for (let t = 0; t <= 20; t++) {
    assert.equal(await strip.get(t), t)
    strip.ahead(t + 1)
  }
  await strip.rest()
  assert.deepEqual([traced, joined], [range(0, 20), range(0, 20)])
  // El séptimo no se deja, y hace falta para el tercero: los dos primeros salen bien, y se sabe al pedir ese
  const bad = new Strip<number>([0, 20], { take: async (at) => assert.ok(at < 7, "no se deja"), join: async () => {}, show: async (at) => at })
  for (const t of [0, 1]) {
    assert.equal(await bad.get(t), t)
    bad.ahead(t + 1)
  }
  await bad.rest()
  await assert.rejects(bad.get(2), /no se deja/)
})

test("un salto de luz es como un corte: no se junta nada de un lado con lo del otro, y a cada lado la ventana sigue entera, quepan los que quepan en la tarjeta", async () => {
  for (const how of REACHES) for (const jumps of [[], [9], [1], [19], [9, 10, 11, 12], [5, 14], [6, 9, 11]]) {
    const { strip, traced, joined, windows } = fake([0, 19], jumps, how)
    for (let t = 0; t <= 19; t++) assert.equal(await strip.get(t), t)
    assert.deepEqual([traced, joined], [range(0, 19), range(0, 19)])
    const ends = [0, ...jumps, 20]
    for (const [t, w] of windows) { const i = ends.findLastIndex((k) => k <= t); assert.equal(w.length, Math.min(cycleOf(how), ends[i + 1] - ends[i]), `con saltos en ${jumps}, el ${t} se junta con ${w}`) }
  }
  // Al empezar por la mitad no se sabe si lo hubo antes: vale con lo que hay
  const { strip } = fake([0, 50], [])
  assert.equal(await strip.get(30), 30)
})
