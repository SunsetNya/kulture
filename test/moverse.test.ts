// Mover la vista a mano: que la rueda vaya a lo que se señala, que se gire alrededor de lo agarrado y que no dependa de la pantalla.

import { test } from "node:test"
import assert from "./asegura.ts"
// @ts-ignore: el visor es JavaScript sin tipos
import { axes, Hands } from "../viewer/js/hands.js"

type V3 = [number, number, number]
const gap = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) < e
/** En qué sitio de la pantalla cae un punto (tangentes, sin el tamaño de la ventana). */
function seen(h: any, p: V3): [number, number] {
  const { ahead, right, up } = axes(h.eye, h.look), d = p.map((v, i) => v - h.eye[i]), dot = (a: number[]): number => a.reduce((s, v, i) => s + v * d[i]!, 0)
  return [dot(right) / dot(ahead), dot(up) / dot(ahead)]
}
function hands(): any {
  const h = new Hands()
  h.eye = [2, -4, 1.5]
  h.look = [0, 0, 0.5]
  return h
}
function settle(h: any, hz = 60): void {
  for (let i = 0; i < hz * 3 && h.step(1 / hz); i++);
}

test("la rueda acerca lo que se señala sin moverlo de debajo del ratón, y nunca lo atraviesa", () => {
  const h = hands(), at: V3 = [0.4, 0.3, 0.9], was = seen(h, at), far = gap(h.eye, at)
  h.zoom(Math.log(0.5), at)
  for (let i = 0; i < 12; i++) {
    h.step(1 / 60)
    const now = seen(h, at)
    assert.ok(near(now[0], was[0]) && near(now[1], was[1]), "sigue en el mismo sitio de la pantalla también a medio camino")
  }
  settle(h)
  assert.ok(near(gap(h.eye, at), far / 2, 1e-3 * far), `a la mitad: ${gap(h.eye, at)} de ${far}`)
  h.closest = 0.01
  for (let i = 0; i < 80; i++) {
    h.zoom(-0.4, at)
    settle(h)
  }
  assert.ok(near(gap(h.eye, at), 0.01, 1e-4), "se queda a un palmo")
  h.zoom(0.7, at)
  settle(h)
  assert.ok(gap(h.eye, at) > 0.019, "y de ahí se sale")
})

test("girar mantiene quieto lo agarrado y a su distancia, y no vuelca", () => {
  const h = hands(), at: V3 = [0.4, 0.3, 0.9], far = gap(h.eye, at)
  h.turn(0.8, -0.3, at)
  settle(h)
  assert.ok(near(gap(h.eye, at), far))
  h.turn(0, -9, at)
  settle(h)
  const { ahead, up } = axes(h.eye, h.look)
  assert.ok(ahead[2]! < -0.999 && Math.hypot(up[0]!, up[1]!) > 0.99, "mira hacia abajo del todo, sin ponerse del revés")
  assert.ok(near(gap(h.eye, at), far))
})

test("girar la cabeza no mueve del sitio; volar sí, y al soltar la tecla se para", () => {
  const h = hands(), eye = [...h.eye] as V3
  h.turn(0.5, 0.1, null)
  settle(h)
  assert.ok(gap(h.eye, eye) < 1e-9)
  h.fly = [0, 2, 0]
  for (let i = 0; i < 60; i++) h.step(1 / 60)
  assert.ok(gap(h.eye, eye) > 1.6 && gap(h.eye, eye) < 2, `en un segundo a 2 m/s: ${gap(h.eye, eye)}`)
  h.fly = [0, 0, 0]
  settle(h)
  assert.equal(h.step(1 / 60), false, "se para del todo: la tarjeta deja de dibujar")
})

test("se mueve igual en una pantalla de 30 que de 165 imágenes por segundo", () => {
  const ends = [30, 60, 165].map((hz) => {
    const h = hands()
    h.zoom(-0.6, [0.4, 0.3, 0.9])
    h.fly = [0.5, 1, 0.2]
    for (let i = 0; i < Math.round(hz * 0.2); i++) h.step(1 / hz)
    return h.eye as V3
  })
  assert.ok(gap(ends[0]!, ends[1]!) < 0.02 && gap(ends[1]!, ends[2]!) < 0.02, JSON.stringify(ends))
})
