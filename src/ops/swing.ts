// Lo que cuelga y va detrás del personaje: coletas, colas, orejas, antenas. Se calcula una vez sobre lo que ya hace y queda como una animación que se suma.

import { Field, forcesFor, windy } from "../core/force.ts"
import { r3 } from "../math/vec.ts"
import { rigObject } from "./rig.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, type State, worldMatrix } from "../core/doc.ts"
import type { Play } from "../core/motion.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { type Clip, type Quat, type RigDef, QI } from "../rig/rig.ts"
import { type Moment, type Swing, swing } from "../rig/swing.ts"
import { fleshOf } from "../rig/flesh.ts"

type Rig = Obj & { rig: RigDef }
export const SWINGS: { readonly [like: string]: Swing & { readonly does: string } } = {
  hair: { does: "pelo, coleta, trenza: pesa y se queda atrás", rate: 1.6, damp: 0.35, weight: 0.8, limit: 75 }, tail: { does: "cola de animal: se menea y vuelve", rate: 2.2, damp: 0.3, weight: 0.25, limit: 60 },
  ears: { does: "orejas largas, borlas, pendientes", rate: 3, damp: 0.25, weight: 0.5, limit: 55 }, antenna: { does: "antena, pluma, muelle: tiembla deprisa", rate: 6, damp: 0.08, weight: 0.05, limit: 35 }, belly: { does: "tripa, mejillas, un bolso pegado: apenas cede", rate: 4, damp: 0.45, weight: 0.3, limit: 14 },
}
const kinds = Object.entries(SWINGS).map(([k, v]) => `${k} (${v.does})`).join("; ")
/** Los nombres que suelen tener los huesos que cuelgan. */
const LOOSE = /cola|coleta|trenza|pelo|melena|oreja|antena|pluma|borla|bufanda|capa|tail|hair|braid|pony|ear(?!th)|antenna|feather|scarf|cape/i
const FPS = 30

defineOp({
  name: "anim.swing",
  label: "Dejar que cuelgue",
  summary: `Unos huesos van detrás de lo que hace el cuerpo, como si pesaran: la coleta se queda atrás al echar a andar, se pasa al frenar y acaba quieta, sin meterse en el cuerpo. ${kinds}. Se calcula sobre lo que el personaje ya hace, y se suma: pídelo lo último, y otra vez si cambias lo de antes.`,
  params: {
    target: S.ref("Personaje (su esqueleto)."), bones: S.words("Los huesos de los que cuelga: van ellos y todo lo que tengan por debajo. Sin decirlo, los que se llaman como algo que cuelga (cola, coleta, oreja, tail, hair…).", { optional: true }),
    like: S.enum(Object.keys(SWINGS), `Cómo se mueve: ${kinds}.`, { default: "hair" }), rate: S.num("Cuántas veces por segundo iría y vendría. Menos, más largo y pesado.", { optional: true, min: 0.2, max: 15 }), damping: S.num("Lo que tarda en pararse: 0.05, tiembla mucho rato; 1, ni se pasa.", { optional: true, min: 0.01, max: 2 }),
    limit: S.num("Lo más que se aparta, en grados.", { optional: true, min: 1, max: 170 }), start: S.num("Desde qué segundo.", { default: 0, min: 0 }), end: S.num("Hasta cuál. Sin decirlo, segundo y medio más de lo que dura la escena.", { optional: true, min: 0.1 }),
    through: S.bool("Que pueda atravesar el cuerpo. Si no, resbala por él.", { default: false }),
    name: S.str("Nombre. Repetirlo lo cambia; anim.delete { clip } lo quita.", { default: "vaivén" }),
  },
  examples: [{ target: "esqueleto", bones: ["coleta"] }, { target: "perro", bones: ["cola"], like: "tail" }, { target: "robot", bones: ["antena.l", "antena.r"], like: "antenna", rate: 8 }],
  run(tx, p) {
    const first = rigObject(tx, p.target) as Rig, id = first.id, { bones } = first.rig, names = bones.map((b) => b.name)
    // Lo que hubiera con ese nombre se rehace: se calcula sin él
    const plays = (first.motion?.plays ?? []).filter((x) => x.part !== p.name)
    if (first.motion?.plays && plays.length !== first.motion.plays.length) tx.update(id, { motion: { ...first.motion, plays }, rig: { ...first.rig, clips: Object.fromEntries(Object.entries(first.rig.clips).filter(([k]) => k !== p.name)) } })
    const asked: string[] = p.bones ?? names.filter((n) => LOOSE.test(n)), odd = asked.find((n) => !names.includes(n))
    if (odd !== undefined) throw new KultureError("not_found", `"${id}" no tiene ningún hueso "${odd}".`, { path: "bones", hint: `Huesos: ${names.join(", ")}.${suggest(odd, names)}` })
    if (!asked.length) throw new KultureError("bad_params", `En "${id}" no hay huesos con nombre de algo que cuelgue.`, { path: "bones", hint: `Di cuáles: ${names.slice(0, 30).join(", ")}. Si no los hay, añádelos con rig.edit y vuelve a vincular la malla.` })
    const set = new Set(asked)
    for (const b of bones) if (b.parent !== null && set.has(b.parent)) set.add(b.name)
    const chain = names.filter((n) => set.has(n)), like = SWINGS[p.like], how: Swing = { rate: p.rate ?? like.rate, damp: p.damping ?? like.damp, weight: like.weight, limit: p.limit ?? like.limit }
    const root = bones.find((b) => b.parent === null && set.has(b.name))
    if (root) throw new KultureError("bad_params", `"${root.name}" es la raíz del esqueleto: se movería el personaje entero.`, { path: "bones", hint: "Di los huesos que cuelgan de él." })
    const state = tx.state, long = timeLength(state), end = p.end ?? Math.max(long, p.start) + 1.5
    if (end <= p.start) throw new KultureError("bad_params", "Tiene que acabar después de empezar.", { path: "end" })
    if (end - p.start > 120) throw new KultureError("bad_params", `Son ${r3(end - p.start)} segundos (máximo 120).`, { path: "end" })
    if (!(long > 0) && !windy(state.objects)) tx.warnings.push(`En la escena no se mueve nada todavía: "${id}" se queda quieto, y lo que cuelga también. Anímalo y repite anim.swing.`)
    const forces = forcesFor(state, id, p.start, end - p.start), count = Math.ceil((end - p.start) * FPS) + 1, r = swing(bones, chain, count, 1 / FPS, (k) => momentOf(state, id, p.start + k / FPS), how, p.through ? null : fleshOf(state, tx.obj(id), chain.map((n) => names.indexOf(n))), forces && new Field(forces))
    const same = (a: Quat, b: Quat): boolean => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) > 1 - 1e-9
    // Solo los huesos que se mueven, y sin claves que no digan nada
    const alive = chain.filter((b) => r.deltas.some((d) => !same(d.get(b) ?? QI, QI))), round = (q: Quat): Quat => q.map((v) => Math.round(v * 1e5) / 1e5 || 0) as unknown as Quat
    if (!alive.length) return { id, name: p.name, bones: chain, still: true }
    const keys = r.deltas.map((d, k) => ({ t: r3(k / FPS), ease: "linear" as const, pose: Object.fromEntries(alive.map((b) => [b, { q: round(d.get(b) ?? QI) }])) })), clip: Clip = { duration: r3((count - 1) / FPS), loop: false, keys, spare: true }
    addSwing(tx, id, p.name, clip, { clip: p.name, part: p.name, start: p.start, end: r3(p.start + clip.duration), fade: 0, hold: true, adds: true })
    tx.focus(id)
    // Una malla que sigue sobre todo a otros huesos y un poco a estos se deformaría con ellos: el cráneo, con la coleta
    const loose = new Set(chain.map((n) => names.indexOf(n)))
    for (const o of tx.objects.values()) {
      const sk = o.skin
      if (!sk || sk.rig !== id || sk.mode !== "auto") continue
      let own = 0, touched = 0
      for (let v = 0; v < sk.n; v++) { let w = 0; for (let k = 0; k < 4; k++) if (loose.has(sk.idx[v * 4 + k])) w += sk.w[v * 4 + k]; if (w > 0.05) touched++; if (w > 0.5) own++ }
      if (touched > 0.002 * sk.n && own < 0.4 * sk.n) tx.warnings.push(`«${o.id}» sigue en parte a lo que cuelga y se deformará con ello. Si no es lo que quieres: { op: "rig.bind", target: "${o.id}", rig: "${id}", without: ${JSON.stringify(asked)} }.`)
    }
    if (r.most >= how.limit - 0.5) tx.warnings.push(`Llega al tope de ${how.limit}°: con \`limit\` más alto, o \`rate\` mayor (más tieso), quedaría más suelto o más pegado.`)
    return { id, name: p.name, bones: alive, start: r3(p.start), end: r3(p.start + clip.duration), most: `${Math.round(r.most)}°` }
  },
})
function momentOf(state: State, id: string, t: number): Moment { const s = stateAtTime(state, t), o = s.objects.get(id) as Rig; return { pose: o.rig.pose, world: worldMatrix(s, o) } }
function addSwing(tx: Tx, id: string, name: string, clip: Clip, play: Play): void {
  const o = rigObject(tx, id) as Rig
  tx.update(id, { rig: { ...o.rig, clips: { ...o.rig.clips, [name]: clip } }, motion: { ...o.motion, plays: [...(o.motion?.plays ?? []), play].sort((a, b) => a.start - b.start) } })
}
