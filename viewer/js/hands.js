// Las cuentas de mover la vista a mano: girar, acercarse, desplazarse y volar. Sin three ni página, para poder probarlas.
// Cada gesto deja algo pendiente y `step` lo gasta poco a poco: así no va a saltos, y tarda lo mismo a 30 que a 165 imágenes por segundo.

/** Cuánto tarda en gastarse lo pendiente, en segundos: la mano no nota retraso y la rueda no da tirones. */
const LAG = { turn: 0.04, zoom: 0.085, slide: 0.03, fly: 0.1 }
/** Lo más que se puede mirar hacia arriba o hacia abajo: justo antes de volcar. */
const STEEP = Math.PI / 2 - 1e-4

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const long = (a) => Math.hypot(...a)
const unit = (a) => {
  const l = long(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** Hacia dónde se mira, y la derecha y el arriba de la pantalla. Z es arriba. */
export function axes(eye, look) {
  const ahead = unit(sub(look, eye)), flat = Math.hypot(ahead[0], ahead[1])
  const right = flat > 1e-9 ? [ahead[1] / flat, -ahead[0] / flat, 0] : [1, 0, 0]
  return { ahead, right, up: [right[1] * ahead[2], -right[0] * ahead[2], right[0] * ahead[1] - right[1] * ahead[0]] }
}

/** Gira un punto alrededor de otro: primero en horizontal y luego en vertical, sobre el eje `right` ya girado. */
function spin(p, pivot, yaw, pitch, right) {
  const [x, y, z] = sub(p, pivot), c = Math.cos(yaw), s = Math.sin(yaw), v = [x * c - y * s, x * s + y * c, z]
  const C = Math.cos(pitch), S = Math.sin(pitch), k = dot(v, right) * (1 - C)
  const cross = [right[1] * v[2] - right[2] * v[1], right[2] * v[0] - right[0] * v[2], right[0] * v[1] - right[1] * v[0]]
  return [0, 1, 2].map((i) => pivot[i] + v[i] * C + cross[i] * S + right[i] * k)
}

export class Hands {
  /** Dónde está el ojo y un punto de lo que mira. */
  eye = [0, -1, 0]
  look = [0, 0, 0]
  /** Lo más cerca que se llega de lo que se señala, y lo más lejos. */
  closest = 1e-3
  farthest = 1e4
  #turn = { yaw: 0, pitch: 0, pivot: [0, 0, 0] }
  #zoom = { left: 0, at: [0, 0, 0] }
  #slide = [0, 0, 0]
  #speed = [0, 0, 0]
  /** Hacia dónde se vuela: derecha, delante y arriba, en metros por segundo. */
  fly = [0, 0, 0]

  /** Mira a la misma profundidad que `at`, sin girar la cabeza: lo que venga después se mide desde ahí. */
  reach(at) {
    const { ahead } = axes(this.eye, this.look)
    this.look = add(this.eye, ahead, Math.max(this.closest, dot(sub(at, this.eye), ahead)))
  }
  turn(yaw, pitch, pivot) {
    this.#turn.yaw += yaw
    this.#turn.pitch += pitch
    this.#turn.pivot = pivot ?? this.eye
    // Sin punto, lo que gira es la cabeza
    this.#turn.head = !pivot
  }
  /** `by`: logaritmo de cuántas veces más lejos (negativo, más cerca) de `at`. */
  zoom(by, at) {
    this.#zoom.left += by
    this.#zoom.at = at
  }
  slide(v) {
    this.#slide = add(this.#slide, v)
  }
  /** Se olvida lo que quedara pendiente: la vista la lleva otro. */
  stop() {
    this.#turn.yaw = this.#turn.pitch = this.#zoom.left = 0
    this.#slide = [0, 0, 0]
    this.#speed = [0, 0, 0]
  }

  /** Avanza `dt` segundos. Devuelve si aún queda movimiento. `now`: sin suavizar. */
  step(dt, now = false) {
    const part = (lag) => (now ? 1 : 1 - Math.exp(-dt / lag)), T = this.#turn, Q = this.#zoom, far = long(sub(this.look, this.eye)) || 1
    let left = 0
    if (T.yaw || T.pitch) {
      const k = part(LAG.turn), yaw = T.yaw * k, { ahead } = axes(this.eye, this.look), high = Math.asin(Math.max(-1, Math.min(1, ahead[2])))
      const pitch = Math.max(-STEEP, Math.min(STEEP, high + T.pitch * k)) - high
      const { right } = axes(this.eye, this.look), r = [right[0] * Math.cos(yaw) - right[1] * Math.sin(yaw), right[0] * Math.sin(yaw) + right[1] * Math.cos(yaw), 0], pivot = T.head ? this.eye : T.pivot
      const eye = spin(this.eye, pivot, yaw, pitch, r)
      this.look = spin(this.look, pivot, yaw, pitch, r)
      this.eye = eye
      T.yaw -= yaw
      T.pitch -= T.pitch * k
      if (Math.abs(T.yaw) + Math.abs(T.pitch) < 1e-5) T.yaw = T.pitch = 0
      else left++
    }
    if (Q.left) {
      const by = Q.left * part(LAG.zoom), gap = long(sub(this.eye, Q.at)) || 1e-9
      // Ni atraviesa lo que se señala ni se pierde de vista
      const s = Math.max(Math.min(1, this.closest / gap), Math.min(Math.max(1, this.farthest / gap), Math.exp(by)))
      this.eye = add(Q.at, sub(this.eye, Q.at), s)
      this.look = add(Q.at, sub(this.look, Q.at), s)
      Q.left -= by
      if (Math.abs(Q.left) < 1e-4 || Math.abs(s - Math.exp(by)) > 1e-9) Q.left = 0
      else left++
    }
    if (long(this.#slide)) {
      const v = this.#slide.map((x) => x * part(LAG.slide))
      this.eye = add(this.eye, v)
      this.look = add(this.look, v)
      this.#slide = sub(this.#slide, v)
      if (long(this.#slide) < far * 1e-6) this.#slide = [0, 0, 0]
      else left++
    }
    if (long(this.fly) || long(this.#speed)) {
      const { ahead, right } = axes(this.eye, this.look), k = part(LAG.fly), old = this.#speed
      this.#speed = add(old, sub(this.fly, old), k)
      // Lo recorrido mientras cambia la velocidad, exacto: igual a 30 que a 165 imágenes por segundo
      const way = this.fly.map((v, i) => v * dt + (old[i] - v) * (now ? 0 : LAG.fly * k)), go = add(add([right[0] * way[0], right[1] * way[0], way[2]], ahead, way[1]), [0, 0, 0])
      this.eye = add(this.eye, go)
      this.look = add(this.look, go)
      if (!long(this.fly) && long(this.#speed) < far * 1e-3) this.#speed = [0, 0, 0]
      else left++
    }
    return left > 0
  }
}
