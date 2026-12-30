// Que un cuerpo pese. Un movimiento hecho de claves pone cada hueso justo donde dice, y por eso parece de muñeco: a nadie le llega la cabeza a la vez que la cadera.
// Aquí se vuelve a hacer lo que ya hace con un cuerpo de verdad (rig/heft.ts), y lo que cambia queda como una animación que se suma. Los pies que pisan y las manos
// que tocan algo siguen en su sitio, porque se colocan después.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { rigObject } from "./rig.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, worldMatrix } from "../core/doc.ts"
import type { Play } from "../core/motion.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { type Clip, type Quat, type RigDef, QI, qconj, qmul, qnorm } from "../rig/rig.ts"
import { alive, standing } from "../rig/life.ts"
import { posedOf } from "../rig/play.ts"
import { buildOf } from "../rig/stance.ts"
import { type Moment, Weighty } from "../rig/heft.ts"
import { lumpsOf, muscleOf } from "../rig/lumps.ts"

type Rig = Obj & { rig: RigDef }
const FPS = 60, smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** Un número para cada nombre: dos personajes no respiran a la vez. */
const hashOf = (s: string): number => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); return h >>> 0 }
const TONES: { readonly [k: string]: number } = { loose: 0.7, normal: 1, tense: 1.6 }

defineOp({
  name: "anim.inertia",
  label: "Que el cuerpo pese",
  summary: "Le da peso a lo que un personaje ya hace: al arrancar, el pecho, la cabeza y los brazos se quedan un poco atrás; al frenar, se pasan y se asientan, cada parte según lo que pesa. Es lo que separa a una persona de un muñeco. Los pies que pisan y las manos que tocan o agarran no se mueven de su sitio. Y cuando se queda quieto, no es una estatua: respira, cambia el peso de pierna y mueve la mirada (`life`). Se calcula sobre todo lo que ya hace y se suma: pídelo después de animarlo, y repítelo si lo cambias.",
  params: {
    target: S.ref("Personaje (su esqueleto)."), tone: S.enum(Object.keys(TONES), "Cómo lleva los músculos: loose (cansado, relajado), normal, tense (marcial, asustado: apenas se nota).", { default: "normal" }),
    amount: S.num("Cuánto se nota: 1, lo que saldría de verdad; 2, el doble, de dibujo animado.", { default: 1, min: 0, max: 3 }), start: S.num("Desde qué segundo.", { default: 0, min: 0 }), end: S.num("Hasta cuál. Sin decirlo, un segundo más de lo que dura la escena.", { optional: true, min: 0 }),
    life: S.num("Lo que se mueve estando quieto: respirar, cambiar de pierna, mirar. 1, lo de cualquiera; 0, nada (un robot, una estatua, alguien muerto).", { default: 1, min: 0, max: 3 }),
    hits: S.any("Golpes que recibe sin caerse: [{ t, bone, push }]. `push`, hacia dónde y con qué fuerza: los m/s a los que iría su cuerpo entero si no pisara ([0, 1.2, 0], un puñetazo de frente a quien mira a −Y).", { optional: true }),
    keep: S.words("Huesos que siguen exactos, con lo que cuelga de ellos: la cabeza de quien no aparta la mirada.", { optional: true }), name: S.str("Nombre. Repetirlo lo cambia; anim.delete { clip } lo quita.", { default: "inercia" }),
  },
  examples: [{ target: "ana" }, { target: "robot", tone: "tense", life: 0 }, { target: "borracho", tone: "loose", amount: 1.6 }, { target: "ana", hits: [{ t: 1.2, bone: "pecho", push: [0, 1, 0] }] }],
  run(tx, p) {
    const first = rigObject(tx, p.target) as Rig, id = first.id, { bones } = first.rig, names = bones.map((b) => b.name)
    // Lo que hubiera con ese nombre se rehace: se calcula sin él
    const plays = (first.motion?.plays ?? []).filter((x) => x.part !== p.name)
    if (first.motion?.plays && plays.length !== first.motion.plays.length) tx.update(id, { motion: { ...first.motion, plays }, rig: { ...first.rig, clips: Object.fromEntries(Object.entries(first.rig.clips).filter(([k]) => k !== p.name)) } })
    const state = tx.state, world = worldMatrix(state, tx.obj(id)), metre = Math.hypot(world[0], world[1], world[2]), bulk = lumpsOf(first.rig, metre)
    if (!bulk) throw new KultureError("bad_params", `No sé qué es cada hueso de "${id}": anim.inertia pide un cuerpo de dos o de cuatro patas.`, { path: "target", hint: "Para lo que cuelga (coletas, colas, cadenas) está anim.swing." })
    const odd = (p.keep as string[] | undefined)?.find((n) => !names.includes(n))
    if (odd !== undefined) throw new KultureError("not_found", `"${id}" no tiene ningún hueso "${odd}".`, { path: "keep", hint: `Huesos: ${names.join(", ")}.` })
    const long = timeLength(state), end = p.end ?? Math.max(long, p.start) + 1
    if (end <= p.start) throw new KultureError("bad_params", "Tiene que acabar después de empezar.", { path: "end" })
    if (end - p.start > 120) throw new KultureError("bad_params", `Son ${r3(end - p.start)} segundos (máximo 120).`, { path: "end" })
    if (!(long > 0)) tx.warnings.push(`En la escena no se mueve nada todavía: "${id}" se queda igual. Anímalo y repite anim.inertia.`)
    // Las piernas y la cadera van donde dice la animación: pisan. Lo demás, con su peso
    const held = new Set([...bulk.part].filter(([, k]) => k === "root" || k === "thigh" || k === "shin" || k === "foot").map(([n]) => n)), keep = new Set<string>(p.keep ?? [])
    for (const b of bones) if (b.parent !== null && keep.has(b.parent)) keep.add(b.name)
    for (const n of keep) held.add(n)
    const tone = TONES[p.tone], metres = bulk.size * metre, count = Math.ceil((end - p.start) * FPS) + 1, plain = new Map<number, Moment>(), raw = (k: number): Moment => { let m = plain.get(k); if (!m) plain.set(k, (m = momentOf(state, id, Math.max(0, p.start + k / FPS)))); return m }
    // Con vida: cuanto más quieto lleva un rato, más se nota
    const build = p.life > 0 ? buildOf(first.rig) : null, who = hashOf(id), root = names.indexOf(bulk.body.root), ends = build ? build.legs.map((l) => l.i) : [], spots = (k: number): Vec3[] => { const m = raw(k), e = posedOf(bones, m.pose); return [root, ...ends].map((i) => m4.point(m.world, e.head[i])) }
    const paces = new Map<number, number>(), pace = (k: number): number => { let v = paces.get(k); if (v === undefined) { const a = spots(k - 1), b = spots(k + 1); paces.set(k, (v = (Math.max(...a.map((x, i) => v3.dist(x, b[i]))) * FPS) / 2 / metres)) } return v }
    const quiet = (k: number): number => { let s = 0, n = 0; for (let j = -24; j <= 24; j += 4) { const w = 1 - Math.abs(j) / 28; s += w * (1 - smooth((pace(k + j) - 0.02) / 0.12)); n += w } return smooth((s / n - 0.35) / 0.6) }, busy = (first.motion?.moves ?? []).filter((m) => m.bone !== undefined && bulk.part.get(m.bone) === "head" || (m as { look?: unknown }).look !== undefined), free = (t: number): number => (busy.some((m) => t >= m.start - 0.3 && t <= ((m as { until?: number }).until ?? m.end ?? Infinity) + 0.3) ? 0 : 1)
    // Si lo que hace ya se mece por su cuenta (anim.act { do: 'wait' }), casi nada: dos vaivenes a la vez son un borracho. Solo cuenta lo que se mueve estando quieto: los pasos
    // de antes no son mecerse. Y se nota poco a poco: encendido de golpe, la cadera daba un salto
    const calms = new Map<number, number>(), calmAt = (k: number): number => { let v = calms.get(k); if (v === undefined) calms.set(k, (v = quiet(k))); return v }, wides = new Map<number, number>()
    const wideAt = (g: number): number => { let v = wides.get(g); if (v === undefined) { const x = [-18, -12, -6, 0, 6, 12, 18].map((j) => (g + j) * 10).filter((k) => calmAt(k) > 0.95).map((k) => spots(k)[0]); wides.set(g, (v = x.length < 2 ? 0 : Math.max(...[0, 1].map((c) => Math.max(...x.map((q) => q[c])) - Math.min(...x.map((q) => q[c])))) / metres)) } return v }
    const plenty = (k: number): number => { let s = 0, n = 0; for (let g = Math.ceil((k - 90) / 10); g * 10 <= k + 90; g++) { const w = 1 - smooth(Math.abs(g * 10 - k) / 90); s += w * (1 - smooth((wideAt(g) - 0.007) / 0.01)); n += w } return s / n }
    const at = (k: number): Moment => { const m = raw(k); if (!build) return m; const t = Math.max(0, p.start + k / FPS), calm = calmAt(k), idle = calm > 0 ? plenty(k) : 1; return { ...m, pose: alive(build, m.pose, who, t, { calm, stands: calm > 0 ? standing(build, m.pose) * idle : 0, eyes: free(t) * idle, much: p.life * (0.35 + 0.65 * idle) }) } }
    const mass = bulk.lumps.reduce((s, l) => s + l.mass, 0), blows = readHits(p.hits, names, id).map((h) => ({ t: h.t, bone: h.bone, push: v3.scale(h.push, mass) }))
    // Antes de empezar ya venía haciendo algo: se arranca medio segundo antes, y si no lo hay, quieto
    const lead = Math.min(30, Math.floor(p.start * FPS)), body = new Weighty({ bones, lumps: bulk.lumps, held, limits: first.rig.limits, muscle: (n) => muscleOf(bulk.part.get(n)!, metres, tone), blows: blows.map((b) => ({ ...b, t: b.t - p.start + lead / FPS })) }, at(-lead), at(-lead), 1 / FPS), all: Map<string, Quat>[] = [], lags: Map<string, Quat>[] = [], shifts: Vec3[] = []
    const grown = (q: Quat): Quat => { if (p.amount === 1) return q; const s = q[3] < 0 ? -1 : 1, a = Math.atan2(Math.hypot(q[0], q[1], q[2]), s * q[3]) * p.amount, l = Math.hypot(q[0], q[1], q[2]); return l < 1e-9 ? q : qnorm([(s * q[0] * Math.sin(a)) / l, (s * q[1] * Math.sin(a)) / l, (s * q[2] * Math.sin(a)) / l, Math.cos(a)]) }
    for (let k = -lead; k < count; k++) {
      const now = at(k), f = body.step(now, 1 / FPS)
      if (k < 0) continue
      // Lo que cambia respecto a lo que ya hacía: lo que pone la vida y, encima, lo que se retrasa cada hueso
      const own = raw(k).pose, d = new Map<string, Quat>()
      for (const n of new Set([...Object.keys(now.pose), ...f.deltas.keys()])) { const q = qmul(qconj(own[n]?.q ?? QI), qmul(now.pose[n]?.q ?? QI, grown(f.deltas.get(n) ?? QI))); d.set(n, qnorm(q)) }
      all.push(d)
      lags.push(f.deltas)
      shifts.push(v3.sub(now.pose[bulk.body.root]?.t ?? [0, 0, 0], own[bulk.body.root]?.t ?? [0, 0, 0]))
    }
    const moved = shifts.some((s) => v3.len(s) > 1e-6)
    const same = (a: Quat): boolean => Math.abs(a[3]) > 1 - 1e-8, lively = names.filter((b) => all.some((d) => d.has(b) && !same(d.get(b)!))), round = (q: Quat): Quat => q.map((v) => Math.round(v * 1e5) / 1e5 || 0) as unknown as Quat
    if (!lively.length && !moved) return { id, name: p.name, still: true }
    // Se calcula a 60 por segundo y se guarda a 30: lo que se queda atrás no va más deprisa que eso
    const keys = all.flatMap((d, k) => (k % 2 && k !== all.length - 1 ? [] : [{ t: r3(k / FPS), ease: "linear" as const, pose: Object.fromEntries([...new Set([...lively, ...(moved ? [bulk.body.root] : [])])].map((b) => [b, { q: round(d.get(b) ?? QI), ...(moved && b === bulk.body.root ? { t: shifts[k].map((v) => Math.round(v * 1e5) / 1e5 || 0) as unknown as Vec3 } : {}) }])) }])), clip: Clip = { duration: r3((all.length - 1) / FPS), loop: false, keys, spare: true }
    add(tx, id, p.name, clip, { clip: p.name, part: p.name, start: p.start, end: r3(p.start + clip.duration), fade: 0, hold: true, adds: true })
    tx.focus(id)
    const swung = plays.filter((x) => x.adds && x.part !== undefined && /^(vaivén|swing)/.test(x.part)).map((x) => x.part)
    if (swung.length) tx.warnings.push(`Lo que cuelga (${swung.join(", ")}) se calculó antes de esto: repite anim.swing para que siga al cuerpo nuevo.`)
    const far = Object.fromEntries(["head", "spine", "arm", "forearm", "hand"].flatMap((k) => { const most = Math.max(0, ...[...bulk.part].filter(([, x]) => x === k).flatMap(([n]) => lags.map((d) => (2 * Math.acos(Math.min(1, Math.abs(d.get(n)?.[3] ?? 1))) * 180) / Math.PI))); return most > 0.05 ? [[k, `${r3(most * p.amount)}°`]] : [] }))
    return { id, name: p.name, start: r3(p.start), end: r3(p.start + clip.duration), most: far }
  },
})
/** Los golpes, tal como se piden: `t`, `bone` y `push`. */
export function readHits(v: unknown, names: readonly string[], id: string): { t: number; bone: string; push: Vec3 }[] {
  if (v === undefined || v === null) return []
  return (Array.isArray(v) ? v : [v]).map((h, i) => {
    const o = (h ?? {}) as { t?: unknown; bone?: unknown; push?: unknown }, bad = (path: string, why: string): never => { throw new KultureError("bad_params", why, { path: `hits[${i}]${path}`, received: h, example: [{ t: 1.2, bone: "pecho", push: [0, 1, 0] }] }) }
    if (typeof o.t !== "number" || !(o.t >= 0)) bad(".t", "`t` es el segundo del golpe.")
    if (typeof o.bone !== "string" || !names.includes(o.bone)) bad(".bone", `"${id}" no tiene ese hueso. Huesos: ${names.join(", ")}.`)
    if (!Array.isArray(o.push) || o.push.length !== 3 || !o.push.every((x) => typeof x === "number" && Math.abs(x) <= 100)) bad(".push", "`push` es [x, y, z], en metros por segundo.")
    return { t: o.t as number, bone: o.bone as string, push: o.push as Vec3 }
  })
}
function momentOf(state: State, id: string, t: number): Moment { const s = stateAtTime(state, t), o = s.objects.get(id) as Rig; return { pose: o.rig.pose, world: worldMatrix(s, o) } }
function add(tx: Tx, id: string, name: string, clip: Clip, play: Play): void {
  const o = rigObject(tx, id) as Rig
  tx.update(id, { rig: { ...o.rig, clips: { ...o.rig.clips, [name]: clip } }, motion: { ...o.motion, plays: [...(o.motion?.plays ?? []), play].sort((a, b) => a.start - b.start) } })
}
