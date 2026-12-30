// Lo que vuela a miles, pedido por lo que se ve: chispas, brasas, polvo, ceniza, nieve, lluvia, hojas. Se echan a volar al dar la orden, contra lo que hay
// en la escena, y de cada una quedan sus vuelos; dónde está en cada instante sale de ellos (motes/motes.ts).

import { Field, forcesFor } from "../core/force.ts"
import { type Box, type Mat4, type Vec3, boxCenter, boxGrow, boxValid, emptyBox, m4, r3, rv, sig, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S, normalizeColor } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, descendants, isShown, sceneBox, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { toldStill, type Told } from "../core/flow.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { hexToLinear, linearToHex } from "../tex/color.ts"
import { Probe } from "../query/probe.ts"
import type { Grain } from "../motes/grains.ts"
import { MOTES, type MoteLook } from "../motes/looks.ts"
import { FOREVER, LEG, type Motes, airOf, flight, luck, planOf } from "../motes/motes.ts"
import { spot } from "./volume.ts"

const EXAMPLE = { op: "particles.emit", look: "sparks", at: [0, 0, 1], start: 1 }
/** Lo más que se echa a volar, y las caras que puede sumar. */
const MOST = 200_000, MOST_TRIS = 4e6
/** Los triángulos de lo que rodean, y lo que se deja entre la última y la vuelta. */
const MOST_AROUND = 3e6, REST = 0.25
/** Para qué es cada número de la suerte de una partícula, a partir de los que usa el vuelo. */
const L = { life: 21, size: 22, speed: 23, cone: 24, turn: 25, x: 26, y: 27, z: 28, tri: 29, u: 30, born: 31, fork: 32, forkAt: 33, bounce: 34, drift: 35 }

defineOp({
  name: "particles.emit",
  label: "Echar partículas",
  summary: `Lo que vuela a miles: ${Object.entries(MOTES).map(([k, v]) => `${k} (${v.does})`).join(", ")}. Chocan con lo que hay, botan o se posan. Las que caen o flotan llenan la escena sin parar (y dan la vuelta sin que se note); chispas, confeti y escombros salen de golpe en \`start\`. Se ven en look, render, vídeo y visor.`,
  params: {
    look: S.enum(Object.keys(MOTES), "Qué es.", { default: "sparks" }),
    at: S.any("De dónde salen: un punto [x, y, z], o un objeto: de encima de él. De lo que llena el aire (polvo, nieve, lluvia…), el centro de la base de su caja.", { optional: true, names: "object" }),
    from: S.ref("En vez de `at`: el objeto que las suelta, por toda su piel. Si se mueve, van saliendo por donde pasa.", { optional: true }),
    size: S.vec3("La caja [ancho, fondo, alto] de la que salen. De lo que llena el aire, por defecto, la escena que se ve.", { optional: true }),
    toward: S.vec3("Hacia dónde salen. Por defecto, hacia arriba; de un objeto, hacia fuera de su piel.", { optional: true }),
    speed: S.num("A cuántos metros por segundo salen las más rápidas.", { optional: true, min: 0, max: 500 }),
    spread: S.num("Cuánto se abren, en grados: 0 un chorro, 40 un abanico, 180 hacia todos lados.", { optional: true, min: 0, max: 180 }),
    count: S.int("Cuántas: las que salen en `seconds`; de las que no paran, las que hay a la vez.", { optional: true, min: 1, max: MOST }),
    start: S.num("En qué segundo de la escena empiezan. Las que no paran, si no se dice, ya están desde el principio.", { optional: true, min: 0 }),
    seconds: S.num("Cuántos segundos están saliendo; 0, de golpe.", { optional: true, min: 0, max: 3600 }),
    loop: S.num("De las que no paran, cada cuántos segundos se repiten: lo que dure tu vídeo, para que dé la vuelta entero.", { optional: true, min: 1, max: 600 }),
    life: S.num("Cuántos segundos viven las que más.", { optional: true, min: 0.05, max: 600 }),
    grain: S.num("Lo que mide cada una, en metros.", { optional: true, min: 1e-5, max: 100 }),
    fall: S.num("A cuántos metros por segundo caen cuando ya van a su paso; negativo, suben.", { optional: true, min: -100, max: 100 }),
    wind: S.any("El viento que las lleva: [x, y] o [x, y, z] en metros por segundo.", { optional: true }),
    gust: S.num("Rachas: 0 viento parejo, 1 a golpes.", { default: 0.3, min: 0, max: 1 }),
    swirl: S.num("A cuántos metros por segundo las revuelve el aire.", { optional: true, min: 0, max: 50 }),
    bounce: S.num("Cuánto botan: 0 nada, 1 sin perder.", { optional: true, min: 0, max: 1 }),
    stay: S.num("Cuántos segundos se quedan donde caen; -1, para siempre.", { optional: true, min: -1, max: 600 }),
    around: S.any("Con qué chocan: por defecto, con todo. Una lista de ids, o null para que lo atraviesen todo.", { optional: true, nullable: true, names: "object" }),
    piece: S.ref("Una malla tuya en vez de la suya: cada partícula es una copia, con sus materiales.", { optional: true }),
    color: S.any("Su color, o una lista: cada una sale de uno. En las que brillan, el de lo más vivo.", { optional: true }),
    material: S.mat("Otro material, en vez del suyo.", { optional: true }),
    slow: S.num("Cuántas veces más despacio que de verdad: 8 es cámara lenta.", { default: 1, min: 0.05, max: 1000 }),
    seed: S.int("Otro número, otras partículas.", { default: 1, min: 0, max: 1e6 }),
    name: S.str("Nombre. Si ya hay unas que se llaman así, las cambia.", { optional: true }),
  },
  examples: [EXAMPLE, { look: "dust", at: [0, 0, 0], size: [4, 4, 2.6] }, { look: "leaves", wind: [2, 0.5], count: 60 }, { look: "embers", at: "hoguera", count: 90 }, { look: "rain", wind: [1.5, 0], loop: 4 }, { look: "debris", at: [0, 0, 0], toward: [1, 0, 1], start: 1 }],
  run(tx, p) {
    const look = MOTES[p.look], wind = windOf(p.wind), name: string = p.name ?? NAMES[p.look]
    if (p.at !== undefined && p.from !== undefined) throw new KultureError("bad_params", "`at` y `from` dicen lo mismo de dos maneras: pon uno.", { path: "from", hint: "`at`: de un punto o de encima de algo. `from`: de toda la piel de un objeto." })
    if (p.piece && p.color !== undefined) throw new KultureError("bad_params", "Una `piece` lleva sus materiales: `color` no le hace nada.", { path: "color", hint: `Pinta "${p.piece}", o di otro \`material\`.` })
    for (const o of [...tx.objects.values()]) if (o.name === name && o.kind === "particles") tx.remove(o.id)

    // Cuándo: las que no paran están ya en marcha, salvo que se diga cuándo empiezan o cuánto dura
    const film = timeLength(tx.state), start: number = p.start ?? 0, root = p.from ? tx.obj(p.from) : null
    const own = root ? [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && !!o.mesh?.nf && isShown(tx.state, o)) : []
    if (root && !own.length) throw new KultureError("wrong_kind", `"${root.id}" no es una malla ni la tiene dentro.`, { path: "from", hint: "Con `at` salen de un punto o de encima de un objeto." })
    const path = root && film > 0 ? pathOf(tx.state, own, start, film, p.slow) : null, moves = !!path?.moves
    const endless = p.seconds === undefined && look.seconds === null && (p.start === undefined || p.start === 0 || p.loop !== undefined) && !moves
    if (!endless && p.loop !== undefined) throw new KultureError("bad_params", moves ? `"${root!.id}" se mueve: lo que suelta no puede dar la vuelta.` : "`loop` es para las que no paran.", { path: "loop", hint: "Quita `loop`, o quita `seconds`." })
    const now = film > 0 ? stateAtTime(tx.state, start) : tx.state, seconds: number = endless ? 0 : (p.seconds ?? look.seconds ?? Math.max(1, (film > start ? film : start + 8) - start)) / (p.seconds === undefined && look.seconds !== null ? 1 : p.slow)

    // De dónde
    const box = look.where === "spot" || root ? null : roomOf(tx, now, p, look), base: Vec3 = root ? [0, 0, 0] : box ? box.at : spot(tx, p.at), size: Vec3 = box ? box.size : (p.size ?? [0, 0, 0])
    if (size.some((v) => !(v >= 0 && v <= 1e4))) throw new KultureError("bad_params", "`size` son tres medidas en metros: [ancho, fondo, alto].", { path: "size", received: p.size })
    // Una mota de verdad no llega a un píxel: se ven las que brillan en la luz, y para eso miden lo que el sitio pida
    const mesh = p.piece ? pieceOf(tx, p.piece) : null, grainSize: number = p.grain ?? (mesh ? mesh.size : p.look === "dust" ? look.size * Math.min(1.4, Math.max(0.05, Math.max(size[0], size[1]) / 4)) : look.size), flat = mesh ? mesh.flat : look.flat
    const swirl: number = p.swirl ?? look.swirl, fall: number = p.fall ?? look.fall
    const law = { drag: look.drag, fall, wind, gust: v3.len(wind) > 0 ? p.gust : 0, swirl, eddy: look.eddy, sway: look.sway * Math.min(3, Math.sqrt(grainSize / look.size)), beat: look.beat / Math.min(2, Math.max(0.5, Math.sqrt(grainSize / look.size))), spin: look.spin, seed: p.seed }

    // Cuánto viven: las que caen de lo alto, lo que tardan en llegar abajo si no es una eternidad; si no, nacen por el camino
    const stay: number = p.stay ?? look.stay, down = Math.max(0.05, fall - wind[2]), tall = look.where === "top" && !root ? size[2] / down : 0
    let life: [number, number] = p.life !== undefined ? [Math.min(p.life, 0.6 * p.life + 0.02), p.life] : tall > 0 ? [Math.min(12, 1.6 * tall + 0.3), Math.min(12, 1.6 * tall + 0.3)] : [look.life[0], look.life[1]]
    const drops = look.drops && p.around !== null ? look.drops : 0, after = endless && stay < 0 ? 6 : stay, ends = (l: number): number => l + Math.max(0, after) + (drops ? 0.5 : 0)
    // Cada cuánto dan la vuelta. Si el vídeo es más corto que su vida, viven menos
    let loop = 0
    if (endless) {
      loop = p.loop !== undefined ? p.loop / p.slow : Math.max(4, Math.ceil(ends(Math.min(life[1], tall > 0 ? 1.45 * tall + 0.3 : life[1])) + REST))
      if (ends(life[1]) > loop - REST) life = life.map((l) => Math.max(0.05, Math.min(l, loop - REST - Math.max(0, Math.min(after, 0.3 * loop))))) as [number, number]
    }
    const settled = endless ? Math.max(0, Math.min(after, loop - REST - life[1])) : after
    const mean = tall > 0 ? Math.min((life[0] + life[1]) / 2, tall + Math.max(0, settled)) : (life[0] + life[1]) / 2, count: number = p.count ?? look.count
    let total = endless ? Math.max(1, Math.round((count * loop) / mean)) : count
    if (total > MOST) throw new KultureError("too_heavy", `Harían falta ${total} para que haya ${count} a la vez.`, { path: "count", hint: `Como mucho, ${Math.floor((MOST * mean) / loop)} a la vez.` })

    // Contra qué
    const tips = { from: base, size, reach: (p.speed ?? look.speed) * Math.min(life[1], 1.5 / look.drag + 0.4) + Math.hypot(wind[0], wind[1]) * life[1] + 1, drop: Math.abs(fall) * life[1] + 1 }
    const { probe, ids, floor } = solidsOf(tx, now, p.around, moves ? new Set(own.map((o) => o.id)) : new Set(), root ? sceneBox(now, own.map((o) => o.id)) : { min: [base[0] - size[0] / 2, base[1] - size[1] / 2, base[2]], max: [base[0] + size[0] / 2, base[1] + size[1] / 2, base[2] + size[2]] }, tips)

    const skin = root ? (path?.frames ?? [skinOf(now, own)]) : null, toward = p.toward ? unit(p.toward) : null, speed: number = p.speed ?? look.speed, open = ((p.spread ?? look.spread) * Math.PI) / 180
    const forces = forcesFor(tx.state, root?.id ?? null, endless ? 0 : start, endless ? loop * p.slow : seconds * p.slow + life[1] * p.slow), field = forces && new Field(forces), push = new Float64Array(3), gale = new Float64Array(3)
    const air = airOf(law), motes = { ...law } as unknown as Motes, X = new Float64Array(6), Y = new Float64Array(6), bounce: number = p.bounce ?? look.bounce
    type Next = { t: number; at: Vec3; v: Vec3; life: number; size: number; kin: boolean }
    const fly = (total: number): { born: number[]; legs: number[]; landed: number; lived: number } => {
      const born: number[] = [], legs: number[] = [], queue: Next[] = []
      let landed = 0, lived = 0
      for (let i = 0; i < total; i++) {
        const l = (k: number): number => luck(p.seed, i, k), t = endless ? (loop * (i + l(L.born))) / total : seconds * ((i + l(L.born)) / total), long = life[0] + (life[1] - life[0]) * l(L.life), big = look.least + (1 - look.least) * l(L.size) ** (look.fine ?? 1.6)
        let at: Vec3, out: Vec3 = look.toward as Vec3, carried: Vec3 = [0, 0, 0]
        if (skin) {
          const f = Math.min(skin.length - 1, Math.floor(t * p.slow * FRAMES)), s = skin[f], hit = s.pick(l(L.tri), l(L.x), l(L.y))
          out = hit.normal
          at = v3.add(hit.point, v3.scale(out, 0.55 * grainSize * big + 1e-4))
          carried = s.drift
        } else {
          at = [base[0] + size[0] * (l(L.x) - 0.5), base[1] + size[1] * (l(L.y) - 0.5), base[2] + size[2] * (look.where === "top" && tall < 1.2 * life[1] ? 1 : l(L.z))]
          // El viento se las lleva: salen de más atrás, para que caigan donde toca
          if (box) { const back = Math.min(long, tall || long) * l(L.drift); at = [at[0] - wind[0] * back, at[1] - wind[1] * back, at[2]] }
        }
        // Dentro del cono, repartidas por igual
        const c = 1 - (1 - Math.cos(open)) * l(L.cone), a = 2 * Math.PI * l(L.turn), r = Math.sqrt(Math.max(0, 1 - c * c)), d = toward ?? out, u = v3.norm(v3.cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), w = v3.cross(d, u), go = speed * (0.3 + 0.7 * Math.sqrt(l(L.speed)))
        const v = look.where === "spot" || p.speed !== undefined ? v3.add(carried, v3.scale(v3.add(v3.scale(d, c), v3.add(v3.scale(u, r * Math.cos(a)), v3.scale(w, r * Math.sin(a)))), go)) : ([wind[0], wind[1], wind[2] - fall] as Vec3)
        queue.push({ t, at, v, life: long, size: big, kin: false })
      }
      for (let i = 0; i < queue.length; i++) {
        const q = queue[i], from = legs.length / LEG, r = 0.5 * grainSize * q.size * (flat ? 0.01 : 1)
        let leg = from, legAt = 0, s = 0, long = q.life, hops = 0
        if (endless) q.t %= loop
        legs.push(0, ...q.at, ...q.v, 0)
        flight(motes, air, i, legs, leg, q.t, 0, X)
        while (legAt + s < long - 1e-6) {
          const ds = Math.min(field ? Math.min(look.step, NUDGE) : look.step, long - legAt - s)
          flight(motes, air, i, legs, leg, q.t + legAt, s + ds, Y)
          const dx = Y[0] - X[0], dy = Y[1] - X[1], dz = Y[2] - X[2], far = Math.hypot(dx, dy, dz)
          const hit = far > 1e-9 ? touch(probe, floor, X, [dx / far, dy / far, dz / far], far) : null
          if (!hit) {
            X.set(Y); s += ds
            // Con fuerzas en la escena, cada poco sale otra vez desde donde está con la velocidad que le dan
            if (!field) continue
            field.at((q.t + legAt + s) * p.slow)
            push.fill(0); gale.fill(0)
            if (field.pulls) field.pull(X[0], X[1], X[2], push)
            if (field.airy) field.air(X[0], X[1], X[2], gale)
            const slow = field.thicks ? Math.exp(-field.thick(X[0], X[1], X[2]) * ds) : 1, catches = 1 - Math.exp(-law.drag * ds)
            const v = [0, 1, 2].map((e) => (X[3 + e] + push[e] * ds + gale[e] * catches) * slow)
            if (Math.hypot(v[0] - X[3], v[1] - X[4], v[2] - X[5]) < 1e-4) continue
            leg = legs.length / LEG
            legAt += s
            legs.push(legAt, X[0], X[1], X[2], v[0], v[1], v[2], 0)
            s = 0
            flight(motes, air, i, legs, leg, q.t + legAt, 0, X)
            continue
          }
          const at = s + (ds * hit.t) / far
          flight(motes, air, i, legs, leg, q.t + legAt, at, Y)
          const V: Vec3 = [Y[3], Y[4], Y[5]], n = v3.dot(hit.normal, [dx, dy, dz]) > 0 ? v3.scale(hit.normal, -1) : hit.normal, into = -v3.dot(V, n), on = v3.add(hit.point, v3.scale(n, r))
          if (!hops && !q.kin) landed++
          legAt += at
          if (bounce > 0 && into > 0.35 && ++hops < 7) {
            // Rebota, y la piel no es un espejo: cada bote sale algo torcido
            const e = bounce * (0.7 + 0.6 * luck(p.seed, i, L.bounce + hops * 7)), side = v3.add(V, v3.scale(n, into)), k = 0.45 * into * (1 - e), wild = (c: number): number => k * (luck(p.seed, i, 60 + hops * 5 + c) - 0.5)
            const v = v3.add(v3.add(v3.scale(side, 0.55 + 0.4 * bounce), v3.scale(n, e * into)), [wild(0), wild(1), wild(2)])
            leg = legs.length / LEG
            legs.push(legAt, ...on, ...v, 0)
            s = 0
            flight(motes, air, i, legs, leg, q.t + legAt, 0, X)
            continue
          }
          if (drops && !q.kin) for (let k = 0; k < drops; k++) {
            const l = (c: number): number => luck(p.seed, i, 80 + k * 4 + c), a = 2 * Math.PI * l(0), up = 0.5 + 0.9 * l(1), side = 0.25 + 0.6 * l(2)
            queue.push({ t: q.t + legAt, at: on, v: v3.add(v3.scale(n, up), v3.scale(v3.sub([Math.cos(a), Math.sin(a), 0], v3.scale(n, v3.dot(n, [Math.cos(a), Math.sin(a), 0]))), side)), life: 0.1 + 0.2 * l(3), size: q.size * (0.35 + 0.35 * l(2)), kin: true })
          }
          if (settled !== 0 && !q.kin) {
            legs.push(legAt, ...on, ...n, 1)
            long = settled < 0 ? FOREVER : Math.max(legAt + 0.02, looksCool(look) ? Math.min(long + 0.1, legAt + settled) : legAt + settled)
          } else long = Math.max(0.01, legAt)
          break
        }
        // Las que revientan al final, en un puñado de menudas
        if (look.forks && !q.kin && !hops && long === q.life && luck(p.seed, i, L.fork) < look.forks) {
          const n = 3 + Math.floor(3 * luck(p.seed, i, L.forkAt))
          for (let k = 0; k < n; k++) { const l = (c: number): number => luck(p.seed, i, 90 + k * 4 + c), z = 2 * l(0) - 1, a = 2 * Math.PI * l(1), e = Math.sqrt(1 - z * z), go = 0.8 + 1.8 * l(2); queue.push({ t: q.t + long, at: [X[0], X[1], X[2]], v: [0.6 * X[3] + go * e * Math.cos(a), 0.6 * X[4] + go * e * Math.sin(a), 0.6 * X[5] + go * z], life: 0.08 + 0.2 * l(3), size: 0.7 * q.size, kin: true }) }
        }
        born.push(q.t, long, q.size, from)
        if (!q.kin) lived += long
      }
      born.push(0, 0, 0, legs.length / LEG)
      return { born, legs, landed, lived }
    }
    // Las que chocan antes viven menos: con unas pocas se ve cuánto, y salen las que hacen falta para que haya las que se piden
    if (endless && probe) total = Math.min(MOST, Math.max(1, Math.round((count * loop) / Math.max(0.02, fly(Math.min(400, total)).lived / Math.min(400, total)))))
    const { born, legs, landed } = fly(total)

    const paint = mesh ? { slots: p.material ? [tx.material(p.material).id] : mesh.materials, tones: 1 } : p.material ? { slots: [tx.material(p.material).id], tones: 1 } : paintOf(tx, look, p.look, p.color), shape = mesh ? (p.material ? { ...mesh.grain, S: new Uint16Array(mesh.grain.S.length) } : mesh.grain) : undefined
    const recipe: Motes = { kind: mesh ? "own" : look.kind, ...(shape ? { own: shape } : {}), slots: paint.tones > 1 ? 1 : paint.slots.length, size: grainSize, flat, ...law, streak: mesh ? 0 : look.streak, fade: [...look.fade] as [number, number], tones: paint.tones, shade: look.shade, loop, main: total, born: Float32Array.from(born), legs: Float32Array.from(legs) }
    const plan = planOf(recipe), tris = plan.triFace.length
    if (tris > MOST_TRIS) throw new KultureError("too_heavy", `Suman ${Math.round(tris / 1e5) / 10} millones de triángulos.`, { path: mesh ? "piece" : "count", hint: `Con count: ${Math.max(1, Math.floor((count * MOST_TRIS) / tris))}${mesh ? ", o una pieza con menos caras (mesh.reduce)" : ""}.` })
    const flow: Told = { start: endless ? 0 : start, end: r6((endless ? 0 : start) + (loop || plan.over) * p.slow), pace: [[0, 1 / p.slow]], motes: recipe }
    const o = tx.add({ name, kind: "particles", mesh: toldStill(flow), materials: paint.slots, smooth: 180 })
    tx.update(o.id, { flow })
    if (box) tx.focus([base[0], base[1], base[2] + size[2] / 2])
    else tx.focus(o.id)
    if (landed === 0 && look.where === "top" && p.around !== null) tx.warnings.push(`Ninguna de "${o.id}" llega a tocar nada: se van antes. Súbeles \`life\`, o baja la altura de la caja (\`size\`).`)
    return {
      id: o.id, look: p.look, count: total, most: plan.most, ...(endless ? { loop: r3(loop * p.slow) } : { start: r3(start), best: r3(start + plan.best * p.slow), end: r3(flow.end) }), ...(box ? { at: rv(base), size: rv(size) } : {}),
      hit: r3(landed / total), ...(ids.length ? { around: ids.length > 12 ? [...ids.slice(0, 12), `y ${ids.length - 12} más`] : ids } : {}), faces: tris, materials: paint.slots,
    }
  },
})

/** Cada cuánto notan las fuerzas de la escena, en segundos. */
const NUDGE = 1 / 15
const NAMES: Record<string, string> = { sparks: "chispas", embers: "brasas", dust: "polvo en el aire", ash: "ceniza", snow: "nieve que cae", rain: "lluvia", leaves: "hojas que caen", petals: "pétalos", fireflies: "luciérnagas", confetti: "confeti", debris: "escombros" }
const r6 = (v: number): number => Math.round(v * 1e6) / 1e6
/** Lo que brilla se enfría aunque se quede en el suelo: no dura más que su vida. */
const looksCool = (look: MoteLook): boolean => !!look.glow
const unit = (v: Vec3): Vec3 => { if (!(v3.len(v) > 1e-9)) throw new KultureError("bad_params", "`toward` es hacia dónde salen, [x, y, z]: no puede ser cero.", { path: "toward", received: v, example: { ...EXAMPLE, toward: [1, 0, 0.5] } }); return v3.norm(v) }
function windOf(v: unknown): Vec3 {
  if (v === undefined) return [0, 0, 0]
  if (Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 200)) return [v[0], v[1], v[2] ?? 0]
  throw new KultureError("bad_params", "`wind` es [x, y] o [x, y, z] en metros por segundo.", { path: "wind", received: v, example: { op: "particles.emit", look: "leaves", wind: [2, 0.5] } })
}

/** Lo más ancho que se llena si no se dice cuánto. */
const WIDE = 14
/** La caja que llenan: la que se pida, o lo que se ve de la escena. */
function roomOf(tx: Tx, now: State, p: Record<string, any>, look: MoteLook): { at: Vec3; size: Vec3 } {
  const all = sceneBox(now), eye = [...now.objects.values()].find((o) => o.camera && isShown(now, o)), W = eye && worldMatrix(now, eye), from: Vec3 | null = W ? [W[12], W[13], W[14]] : null, any = boxValid(all)
  const middle: Vec3 = p.at !== undefined ? spot(tx, p.at) : [...(any ? boxCenter(all) : [0, 0, 0])] as Vec3
  if (p.at === undefined) {
    middle[2] = any ? Math.min(all.min[2], 0) : 0
    // De una escena grande, lo que tiene delante la cámara
    if (W && any && Math.max(all.max[0] - all.min[0], all.max[1] - all.min[1]) > WIDE) { const l = Math.hypot(W[8], W[9]) || 1; middle[0] = W[12] - (W[8] / l) * 0.42 * WIDE; middle[1] = W[13] - (W[9] / l) * 0.42 * WIDE }
  }
  if (p.size) return { at: middle, size: p.size }
  const span = [0, 1].map((c) => { let lo = any ? all.min[c] : -2, hi = any ? all.max[c] : 2; if (from) (lo = Math.min(lo, from[c])), (hi = Math.max(hi, from[c])); return Math.max(2, Math.min(WIDE, 2 * Math.max(hi - middle[c], middle[c] - lo))) })
  const top = Math.max(any ? all.max[2] : 2, from ? from[2] : 0), high = look.where === "top" ? Math.max(3, Math.min(9, top - middle[2] + 1.2)) : Math.max(1.5, Math.min(6, top - middle[2]))
  return { at: middle, size: [sig(span[0]), sig(span[1]), sig(high)] }
}

type Skin = { pick: (tri: number, u: number, v: number) => { point: Vec3; normal: Vec3 }; drift: Vec3; center: Vec3 }
/** La piel de unas cosas, para sacar puntos de ella, repartidos por igual. */
function skinOf(state: State, own: readonly Obj[], drift: Vec3 = [0, 0, 0]): Skin {
  const parts = own.map(({ id }) => { const o = state.objects.get(id)!; return { q: shownTriangles(o).positions, W: worldMatrix(state, o) } }), sum = new Float64Array(parts.reduce((n, x) => n + x.q.length / 9, 0)), corner = ({ q, W }: { q: Float32Array; W: Mat4 }, k: number): Vec3 => m4.point(W, [q[k], q[k + 1], q[k + 2]])
  let all = 0, n = 0, center: Vec3 = [0, 0, 0]
  for (const x of parts) for (let k = 0; k < x.q.length; k += 9) { const a = corner(x, k), b = corner(x, k + 3), c = corner(x, k + 6), s = v3.len(v3.cross(v3.sub(b, a), v3.sub(c, a))); sum[n++] = all += s; center = v3.add(center, v3.scale(v3.add(v3.add(a, b), c), s / 3)) }
  return {
    drift, center: v3.scale(center, 1 / (all || 1)),
    pick(tri, u, v) {
      let lo = 0, hi = sum.length - 1
      while (lo < hi) { const m = (lo + hi) >> 1; if (sum[m] < tri * all) lo = m + 1; else hi = m }
      let k = lo, i = 0
      while (k >= parts[i].q.length / 9) k -= parts[i++].q.length / 9
      const x = parts[i], a = corner(x, k * 9), b = corner(x, k * 9 + 3), c = corner(x, k * 9 + 6), r = Math.sqrt(u), n = v3.cross(v3.sub(b, a), v3.sub(c, a))
      return { point: v3.add(v3.scale(a, 1 - r), v3.add(v3.scale(b, r * (1 - v)), v3.scale(c, r * v))), normal: v3.norm(m4.det3(x.W) < 0 ? v3.scale(n, -1) : n) }
    },
  }
}
const FRAMES = 30
/** Por dónde va lo que las suelta, mientras las suelta. */
function pathOf(state: State, own: readonly Obj[], start: number, film: number, slow: number): { moves: boolean; frames: Skin[] } | null {
  const n = Math.min(900, Math.max(1, Math.ceil((film - start) * FRAMES))), at = (i: number): State => stateAtTime(state, start + i / FRAMES)
  // Se mira en unos cuantos momentos si va a algún sitio
  const places = [0, 0.17, 0.41, 0.68, 1].map((u) => { const s = at(u * n); return own.map((o) => worldMatrix(s, s.objects.get(o.id)!).join() + (s.objects.get(o.id)!.skin ? u : "")).join() })
  if (places.every((x) => x === places[0])) return null
  const frames: Skin[] = []
  for (let i = 0; i <= n; i++) {
    const s = skinOf(at(i), own), was = frames[i - 1]
    // En una escena a cámara lenta, lo que se ve despacio va deprisa
    frames.push({ ...s, drift: was ? v3.scale(v3.sub(s.center, was.center), FRAMES * slow) : [0, 0, 0] })
  }
  if (frames[1]) frames[0] = { ...frames[0], drift: frames[1].drift }
  return { moves: true, frames }
}

/** Con lo que chocan: las mallas que hay por donde van, y el suelo del cero si no hay otro debajo. */
function solidsOf(tx: Tx, now: State, around: unknown, but: ReadonlySet<string>, room: Box, far: { reach: number; drop: number }): { probe: Probe | null; ids: string[]; floor: number } {
  if (around === null) return { probe: null, ids: [], floor: -Infinity }
  const asked = around === undefined ? null : new Set((Array.isArray(around) ? around : [around]).flatMap((id) => { const o = tx.obj(id as string); return [o.id, ...descendants(tx.state, o.id).map((x) => x.id)] }))
  const lo = [room.min[0] - far.reach, room.min[1] - far.reach, room.min[2] - far.drop - far.reach], hi = room.max.map((v) => v + far.reach), ids: string[] = [], parts: { P: Float32Array; N: Float32Array; W: Mat4 }[] = []
  let low = Math.min(0, room.min[2]), tris = 0
  for (const o of now.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh?.nf || o.flow || but.has(o.id) || (asked && !asked.has(o.id)) || !isShown(now, o)) continue
    const b = worldBox(now, o)
    if (!boxValid(b)) continue
    low = Math.min(low, b.min[2])
    if ([0, 1, 2].some((c) => b.min[c] > hi[c] || b.max[c] < lo[c])) continue
    const t = shownTriangles(o)
    if ((tris += t.positions.length / 9) > MOST_AROUND) throw new KultureError("too_heavy", `Lo que rodean suma más de ${MOST_AROUND / 1e6} millones de triángulos.`, { path: "around", hint: `Di solo lo que importa: around: ["${ids[0] ?? o.id}"], o null para que lo atraviesen.` })
    ids.push(o.id)
    parts.push({ P: t.positions, N: t.normals, W: worldMatrix(now, o) })
  }
  if (!parts.length) return { probe: null, ids, floor: low }
  const P = new Float32Array(tris * 9), N = new Float32Array(tris * 9)
  let n = 0
  for (const { P: q, N: m, W } of parts) { const one = new Probe(q, m, W); P.set(one.positions, n); N.set(one.facing, n); n += q.length }
  return { probe: new Probe(P, N).many(), ids, floor: low }
}
/** Lo primero que toca, en ese tramo. */
function touch(probe: Probe | null, floor: number, X: Float64Array, d: Vec3, far: number): { point: Vec3; normal: Vec3; t: number } | null {
  const from: Vec3 = [X[0], X[1], X[2]], hit = probe?.cast(from, d, far) ?? null, t = d[2] < 0 ? (floor - from[2]) / d[2] : Infinity
  if (t >= 0 && t <= far && !(hit && hit.t <= t)) return { point: v3.add(from, v3.scale(d, t)), normal: [0, 0, 1], t }
  return hit
}

/** La malla que hace de partícula: centrada, de tamaño 1 y con lo más fino hacia arriba. */
function pieceOf(tx: Tx, id: string): { grain: Grain; size: number; flat: boolean; materials: string[] } {
  const o = tx.obj(id)
  if (o.kind !== "mesh" || !o.mesh?.nf || o.flow) throw new KultureError("wrong_kind", `"${o.id}" no es una malla.`, { path: "piece", hint: descendants(tx.state, o.id).length ? "Un grupo, antes, en una sola pieza: object.join." : "Cualquier malla vale, mejor de pocas caras." })
  const t = shownTriangles(o), W = worldMatrix(tx.state, o), nm = m4.normalMatrix(W), b = emptyBox(), P: Vec3[] = []
  for (let i = 0; i < t.P.length; i += 3) { const q = m4.point(W, [t.P[i], t.P[i + 1], t.P[i + 2]]); P.push(q); boxGrow(b, q) }
  const c = boxCenter(b), span = [0, 1, 2].map((k) => b.max[k] - b.min[k]), size = Math.max(...span), thin = span.indexOf(Math.min(...span)), order = [(thin + 1) % 3, (thin + 2) % 3, thin], flip = m4.det3(W) < 0
  const Q = new Float32Array(t.P.length), N = new Float32Array(t.P.length), T = Uint32Array.from(t.corner)
  P.forEach((q, i) => { const n = v3.norm(m4.dir(nm, [t.N[i * 3], t.N[i * 3 + 1], t.N[i * 3 + 2]])); for (let k = 0; k < 3; k++) (Q[i * 3 + k] = (q[order[k]] - c[order[k]]) / size), (N[i * 3 + k] = n[order[k]]) })
  if (flip) for (let i = 0; i < T.length; i += 3) { const x = T[i + 1]; T[i + 1] = T[i + 2]; T[i + 2] = x }
  const materials = o.materials.length ? [...o.materials] : [tx.material("default").id]
  return { grain: { P: Q, N, T, S: Uint16Array.from(t.triMaterial, (s) => Math.min(s, materials.length - 1)) }, size, flat: Math.min(...span) < 0.35 * size, materials }
}

/** Sus materiales: los tonos de lo que brilla, o el suyo con sus colores. */
function paintOf(tx: Tx, look: MoteLook, kind: string, asked: unknown): { slots: string[]; tones: number } {
  const colors = asked === undefined ? undefined : (Array.isArray(asked) ? asked : [asked]).map((c) => normalizeColor(c) ?? (() => { throw new KultureError("bad_params", "`color` es un color, o una lista de 2 a 24.", { path: "color", received: asked, example: { op: "particles.emit", look: kind, color: ["#e23b4e", "#f6b93b"] } }) })())
  if (colors && (!colors.length || colors.length > 24)) throw new KultureError("bad_params", "`color` es un color, o una lista de 2 a 24.", { path: "color", received: asked })
  const make = (name: string, set: Record<string, unknown>): string => { if (!tx.materials.has(name)) runOp(tx, tx.state, { op: "material.create", name, ...set }, `el material «${name}»`, new Set()); return tx.material(name).id }
  if (look.glow) {
    if (colors && colors.length > 1) throw new KultureError("bad_params", "Lo que brilla lleva un solo color, y de ahí se apaga.", { path: "color", received: asked, hint: `color: "${colors[0]}".` })
    const word = NAMES[kind].replace(/s$/, "")
    return { tones: look.glow.length, slots: look.glow.map(([c, strength], i) => { const own = colors ? tinted(colors[0], i / (look.glow!.length - 1)) : c; return make(`${word}${colors ? ` ${colors[0]}` : ""} ${i + 1}`, { color: i === look.glow!.length - 1 ? "#1a1412" : own, roughness: 0.9, specular: 0.1, ...(strength ? { emissive: own, emissiveStrength: strength } : {}) }) }) }
  }
  const { name, set, colors: usual } = look.made!, list = colors ?? usual
  if (!list || list.length === 1) return { tones: 1, slots: [make(list && colors ? `${name} ${list[0]}` : name, { ...set, ...(list ? { color: list[0] } : {}) })] }
  return { tones: 1, slots: [make(colors ? `${name} ${list.join(" ")}` : name, { ...set, color: colors ? list[0] : set.color, pieces: { by: "parts", colors: list } })] }
}
/** Del color que se pide, el tono que toca: casi blanco en lo más vivo, y cada vez más hondo. */
function tinted(color: string, u: number): string {
  const c = [0, 0, 0]
  hexToLinear(color, c)
  const top = Math.max(...c, 1e-3), pale = Math.max(0, 0.55 - 1.4 * u), deep = 1 + 1.6 * Math.max(0, u - 0.4)
  const [r, g, b] = c.map((v) => ((1 - pale) * (v / top) ** deep + pale) * (1 - 0.75 * u))
  return linearToHex(r, g, b)
}
