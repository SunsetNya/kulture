// Cuántos pasos y cuándo. Quien va de aquí a allí arranca, coge velocidad, cambia de paso y frena, y los pies solo caen bien si
// cada cosa empieza y acaba cuando un pie pisa y, al parar, se ha andado justo lo que mide el camino. Aquí se decide cuántas medias
// vueltas dura cada cosa y cuánto se alarga o se acorta el paso para que cuadre. Son cuentas sueltas: no sabe de esqueletos.

/** Una manera de andar dentro de un camino. Las longitudes y los segundos, del mundo; los momentos, en partes de su vuelta. */
export type Pace = {
  readonly speed: number
  /** Cuánto dura una vuelta: dos pasos. */
  readonly lap: number
  /** En qué momento empieza a pisar un pie (el otro, media vuelta después). */
  readonly beat: number
  /** A cuántos metros de camino se cambia a ella, y cuántas vueltas va por delante de la de antes para pisar a la vez. */
  readonly at: number
  readonly ahead: number
}
export type Paced = {
  readonly time: number
  /** Por qué momento de su vuelta empieza la primera. */
  readonly from: number
  /** De cada una: cuándo empieza a sonar y cuánto tarda en entrar. La última se va en los últimos `leave` segundos. */
  readonly plays: readonly { readonly start: number; readonly fade: number }[]
  readonly leave: number
  /** A cuántos segundos va a qué velocidad. */
  readonly speeds: readonly (readonly [number, number])[]
  /** Por cuánto se multiplica el paso (con escaleras, el de después de la última), y cuántos se dan. */
  readonly stretch: number
  readonly steps: number
}

/** Lo que se tarda en coger velocidad o en frenar, en metros por segundo cada segundo. */
const PUSH = 2.5
/** Alargar el paso cuesta más que acortarlo, y mucho más si es bastante: quien anda erguido ya pisa con la pierna casi recta, y para llegar más lejos tendría que dejar caer la cadera. */
const cost = (k: number): number => (k > 1 ? 3 * Math.log(k) + 9 * Math.log(Math.max(1, k / 1.06)) : -Math.log(k))

/** El plan para andar `length` metros. `second`: empieza con el otro pie. */
export function paced(gaits: readonly Pace[], length: number, second = false): Paced {
  const n = gaits.length, first = gaits[0], last = gaits[n - 1], half = (g: Pace): number => g.lap / 2, ramp = (g: Pace, j: number): number => (j * half(g) * g.speed) / 2
  const swift = (g: Pace): number => Math.max(1, Math.round(g.speed / PUSH / half(g)))
  /** Los cambios de paso: lo que dura cada uno y los metros que gasta. */
  const fades = gaits.map((g, i) => (i ? Math.min(1.2, Math.max(0.3 * g.lap, Math.abs(g.speed - gaits[i - 1].speed) / PUSH)) : 0))
  let go = swift(first), stop = swift(last)
  const cruise: number[] = new Array(n).fill(0)
  /** Lo que se anda a paso fijo en cada una para que los cambios caigan donde se pide; en la última, lo que sobra. */
  const share = (): number => {
    let far = ramp(first, go)
    for (let i = 0; i < n; i++) {
      const upTo = i + 1 < n ? gaits[i + 1].at : length - ramp(last, stop)
      cruise[i] = (upTo - far) / gaits[i].speed
      if (i + 1 === n) break
      cruise[i] = Math.max(0, cruise[i])
      far += cruise[i] * gaits[i].speed + (fades[i + 1] * (gaits[i].speed + gaits[i + 1].speed)) / 2
    }
    return cruise[n - 1]
  }
  // En poco sitio se arranca y se frena más deprisa
  while (share() < 0 && (go > 1 || stop > 1)) go >= stop ? go-- : stop--
  const from = first.beat + (second ? 0.5 : 0)
  /** Por dónde va la vuelta de la última cuando se para, si a paso fijo va `c` segundos. */
  const phase = (c: number): number => {
    let laps = from + (go * half(first)) / first.lap
    for (let i = 0; i < n; i++) {
      if (i) laps += gaits[i].ahead + (fades[i] / 2) * (1 / gaits[i - 1].lap + 1 / gaits[i].lap)
      laps += (i + 1 < n ? cruise[i] : c) / gaits[i].lap
    }
    return laps + (stop * half(last)) / last.lap
  }
  const walked = (c: number): number => ramp(first, go) + gaits.reduce((s, g, i) => s + (i ? (fades[i] * (gaits[i - 1].speed + g.speed)) / 2 : 0) + (i + 1 < n ? cruise[i] : c) * g.speed, 0) + ramp(last, stop)
  // Se para cuando un pie pisa: de los momentos en que eso pasa, el que menos cambia el paso
  const spare = Math.max(0, cruise[n - 1]), beats = 2 * (phase(spare) - last.beat)
  let best = Infinity, tail = spare
  for (let b = Math.floor(beats) - 1; b <= Math.ceil(beats) + 1; b++) {
    const c = spare + ((b - beats) / 2) * last.lap
    if (c < -1e-9) continue
    const price = cost(length / walked(Math.max(0, c)))
    if (price < best - 1e-12) (best = price), (tail = Math.max(0, c))
  }
  cruise[n - 1] = tail
  const speeds: [number, number][] = [[0, 0], [go * half(first), first.speed]], plays = [{ start: 0, fade: go * half(first) }]
  const knot = (t: number, v: number): void => { if (t > speeds[speeds.length - 1][0] + 1e-9) speeds.push([t, v]) }
  let t = go * half(first), laps = go / 2
  for (let i = 0; i < n; i++) {
    if (i) {
      plays.push({ start: t, fade: fades[i] })
      laps += (fades[i] / 2) * (1 / gaits[i - 1].lap + 1 / gaits[i].lap)
      knot((t += fades[i]), gaits[i].speed)
    }
    laps += cruise[i] / gaits[i].lap
    knot((t += cruise[i]), gaits[i].speed)
  }
  const leave = stop * half(last)
  knot(t + leave, 0)
  return { time: t + leave, from: from % 1, plays, leave, speeds, stretch: length / walked(tail), steps: Math.round(2 * (laps + stop / 2)) }
}

// ------------------------------------------------------------------ con escaleras

/**
 * Un tramo de escalera dentro de un camino: a cuántos metros están el primer canto y el último, lo que mide un peldaño y con qué pasos se
 * sube (`ahead`, respecto a los de andar): de uno en uno o de varios en varios. En el momento `mark` de su vuelta el pie que pisa está `off` metros por delante del cuerpo.
 */
export type Stairs = { readonly from: number; readonly to: number; readonly run: number; readonly pace: Pace; readonly mark: number; readonly off: number }
/** `which`: con qué pasos va cada cosa que suena: 0, los de andar; 1, los del primer tramo… */
export type PacedOver = Paced & { readonly which: readonly number[] }

/**
 * El plan para un camino con escaleras. En cada tramo los pies tienen que caer en mitad de los peldaños, así que lo que se anda antes se
 * cuadra para llegar al primer canto en el momento justo de la vuelta: a paso fijo siempre hay un instante, a menos de un paso, en que
 * cambiar de unos pasos a otros deja los pies donde toca. Lo que sobra se arregla después del último tramo, como al andar por llano.
 */
export function pacedOver(flat: Pace, flights: readonly Stairs[], length: number, second = false): PacedOver {
  const half = (g: Pace): number => g.lap / 2, swift = (g: Pace): number => Math.max(1, Math.round(g.speed / PUSH / half(g))), blend = (a: Pace, b: Pace): number => Math.min(1.2, Math.max(0.3 * b.lap, Math.abs(b.speed - a.speed) / PUSH))
  const speeds: [number, number][] = [[0, 0]], plays: { start: number; fade: number }[] = [], which: number[] = []
  let t = 0, s = 0, v = 0, laps = 0, beats = 0, now: Pace | null = null
  /** Pasan `dt` segundos, y se acaba yendo a `to`. */
  const go = (dt: number, to: number): void => {
    if (dt < 1e-9) return
    s += (dt * (v + to)) / 2
    t += dt
    v = to
    const last = speeds[speeds.length - 1]
    speeds.push([Math.max(t, last[0] + 1e-9), to])
  }
  const play = (g: Pace, id: number, fade: number): void => void (plays.push({ start: t, fade }), which.push(id), (now = g))
  const turnsIn = (T: number, a: Pace, b: Pace): number => (T / 2) * (1 / a.lap + 1 / b.lap)
  /** Echa a andar con esos pasos, en `n` medias vueltas y a una velocidad `k` veces la suya hasta entonces. */
  const start = (g: Pace, id: number, n: number, reach = (n * half(g) * g.speed) / 2): void => {
    laps = g.beat + (second ? 0.5 : 0)
    play(g, id, n * half(g))
    const T = n * half(g), extra = reach - (T * g.speed) / 2
    // Si tiene que recorrer algo más o menos de lo suyo, va algo más o menos deprisa a mitad
    if (Math.abs(extra) > 1e-6) go(T / 2, Math.max(0.05 * g.speed, g.speed / 2 + (2 * extra) / T)), go(T / 2, g.speed)
    else go(T, g.speed)
    laps += n / 2
    beats += n / 2
  }
  const cruise = (dt: number, at = v): void => {
    if (dt < 1e-6) return
    if (Math.abs(at - v) > 1e-6) {
      const back = v, soft = Math.min(dt / 3, 0.3)
      go(soft, at), go(dt - 2 * soft, at), go(soft, back)
    } else go(dt, v)
    laps += dt / now!.lap
    beats += dt / now!.lap
  }
  const change = (g: Pace, id: number, ahead: number, T: number): void => {
    const was = now!, more = turnsIn(T, was, g)
    play(g, id, T)
    go(T, g.speed)
    laps += more + ahead
    beats += more
  }

  flights.forEach((f, i) => {
    const { pace: p } = f, step = p.speed * half(p), most = f.from - f.run / 2 - f.off, line = (phase: number): number => most + 2 * step * (phase - f.mark)
    /** Cuánto hay que ir a paso fijo con `g`, si en 0 s se acabaría de cambiar en `S` y en el momento `phase`: lo más que quepa. */
    const wait = (g: Pace, S: number, phase: number): number | null => {
      const gain = g.speed - (2 * step) / g.lap, off = line(phase) - S
      if (Math.abs(gain) < 0.15 * g.speed) return null
      let best: number | null = null
      for (let n = -400; n <= 400; n++) { const c = (off + n * step) / gain; if (c >= -1e-9 && S + c * g.speed <= most + 0.02 * step && (best === null || c > best)) best = Math.max(0, c) }
      return best
    }
    if (!now) {
      const T = blend(flat, p)
      for (let n = swift(flat); n >= 1 && !now; n--) {
        const S = (n * half(flat) * flat.speed) / 2 + (T * (flat.speed + p.speed)) / 2, c = wait(flat, S, flat.beat + (second ? 0.5 : 0) + n / 2 + turnsIn(T, flat, p) + p.ahead)
        if (c === null) continue
        start(flat, 0, n)
        cruise(c)
        change(p, i + 1, p.ahead, T)
      }
      if (!now) {
        // Está al pie de la escalera: sale ya con esos pasos
        const own = (half(p) * p.speed) / 2, at = line(p.beat + (second ? 0.5 : 0) + 0.5), n = Math.round((own - at) / step)
        let reach = at + n * step
        while (reach < 0.1 * step) reach += step
        start(p, i + 1, 1, reach)
      }
    } else {
      const was = flights[i - 1].pace, A = blend(was, flat), B = blend(flat, p), S = s + (A * (was.speed + flat.speed)) / 2 + (B * (flat.speed + p.speed)) / 2, c = wait(flat, S, laps - was.ahead + turnsIn(A, was, flat) + turnsIn(B, flat, p) + p.ahead)
      if (c !== null) {
        change(flat, 0, -was.ahead, A)
        cruise(c)
        change(p, i + 1, p.ahead, B)
      } else {
        // Un descansillo: se cruza con los mismos pasos, algo más largos o más cortos para que el primero del tramo siguiente caiga bien
        const same = Math.abs(was.speed - p.speed) < 1e-6 && Math.abs(was.lap - p.lap) < 1e-6, T = same ? 0 : blend(was, p), far = Math.max(0, most - s - (T * (was.speed + p.speed)) / 2), dt = far / was.speed
        const phase = laps + dt / was.lap + (T ? turnsIn(T, was, p) + p.ahead - was.ahead : 0), miss = ((((line(phase) - most) / step) % 1) + 1.5) % 1 - 0.5
        // `miss` pasos de más en el mismo sitio: se tarda en consecuencia más o menos
        const long = Math.max(0, dt - (miss * step) / was.speed)
        if (far > 0.5 * step && long > 0) cruise(long, far / long)
        else cruise(dt)
        if (!same) change(p, i + 1, p.ahead - was.ahead, T)
      }
    }
    // Hasta el paso que ya cae arriba
    const top = f.to + f.run / 2 - f.off
    cruise(Math.max(0, (top - s) / p.speed))
  })

  // Lo que queda: como al andar por llano, se para cuando un pie pisa, con el paso que menos haya que cambiar
  const last = flights[flights.length - 1].pace, left = length - s
  type End = { readonly price: number; readonly k: number; readonly c: number; readonly stop: number; readonly g: Pace; readonly T: number }
  let best: End | null = null
  for (const g of [flat, last]) {
    const T = g === last ? 0 : blend(last, g), phase = laps + (g === last ? 0 : turnsIn(T, last, g) - last.ahead)
    for (let stop = swift(g); stop >= 1; stop--) for (let b = 0; b < 400; b++) {
      // Acaba en el momento en que pisa un pie, media vuelta más tarde cada vez
      const c = (Math.ceil(2 * (phase - g.beat) - 1e-9) / 2 + g.beat + b / 2 - phase) * g.lap, own = (T * g.speed) / 2 + c * g.speed + (stop * half(g) * g.speed) / 2, k = (left - (T * last.speed) / 2) / own
      if (!(k > 0)) break
      const price = cost(k) + 0.04 * (swift(g) - stop) + (g === last ? 0.25 + 0.05 * c : 0)
      if (!best || price < best.price) best = { price, k, c, stop, g, T }
      if (k < 0.5) break
    }
  }
  const { k, c, stop, g, T } = best!, id = g === last ? flights.length : 0, fast = { ...g, speed: g.speed * k }
  if (g !== last) change(fast, id, -last.ahead, T)
  else if (Math.abs(k - 1) > 1e-6) go(1e-3, fast.speed)
  cruise(c)
  const leave = stop * half(g)
  go(leave, 0)
  beats += stop / 2
  return { time: t, from: (((now === null ? 0 : plays.length ? (which[0] === 0 ? flat.beat : flights[which[0] - 1].pace.beat) : 0) + (second ? 0.5 : 0)) % 1 + 1) % 1, plays, which, leave, speeds, stretch: k, steps: Math.round(2 * beats) }
}
