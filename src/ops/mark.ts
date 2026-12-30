// Marcas en la línea de tiempo: momentos con nombre. Valen como segundo en cualquier orden («golpe», «golpe+0.5»), dicen por qué cámara se mira desde ahí, y
// al moverlas se puede llevar todo lo que viene detrás. Cómo se leen, en src/core/marks.ts.

import { r3 } from "../math/vec.ts"
import { defineOp, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Animated, type Motion, FOREVER } from "../core/motion.ts"
import type { Mark, SceneSettings } from "../core/scene.ts"
import { remarked } from "../core/formula.ts"
import { remapRule } from "../core/rules.ts"
import { timeLength } from "../core/time.ts"
import { putMotion } from "./animate.ts"

/** Cambia en todas las cuentas una marca por otro nombre, o por su segundo. De quién son las que la nombraban. */
function remark(tx: Tx, name: string, to: string | number): string[] {
  const hit: string[] = [], text = (t: string): string => remarked(t, name, to)
  const again = (m: Motion): Motion => ({ ...m, ...(m.drives ? { drives: Object.fromEntries(Object.entries(m.drives).map(([k, d]) => [k, { ...d, text: text(d.text) }])) } : {}), ...(m.rules ? { rules: m.rules.map((r) => remapRule(r, (id) => id, text)) } : {}) })
  const see = (o: Animated, id: string, put: (m: Motion) => void): void => { if (!o.motion?.drives && !o.motion?.rules) return; const next = again(o.motion); if (JSON.stringify([next.drives, next.rules]) !== JSON.stringify([o.motion.drives, o.motion.rules])) (put(next), hit.push(id)) }
  for (const o of [...tx.objects.values()]) see(o, o.id, (motion) => tx.update(o.id, { motion }))
  for (const m of [...tx.materials.values()]) see(m, m.id, (motion) => putMotion(tx, { of: "material", id: m.id }, motion))
  see(tx.scene, "scene", (motion) => tx.setScene({ motion }))
  return hit
}

/** Todo lo que pasa desde un segundo en adelante, tantos segundos después (o antes). */
function pushedBack<T extends Animated>(o: T, from: number, by: number): T {
  const m = o.motion
  if (!m) return o
  const on = (t: number): number => (t >= from - 1e-6 && t < FOREVER ? t + by : t), late = (x: { start: number }): boolean => x.start >= from - 1e-6
  const moves = m.moves?.map((x) => (late(x) ? { ...x, start: on(x.start), end: on(x.end) } : x)), plays = m.plays?.map((x) => (late(x) ? { ...x, start: on(x.start), ...(x.end !== undefined ? { end: on(x.end) } : {}) } : x)), rules = m.rules?.map((r) => (r.start === undefined && r.end === undefined ? r : { ...r, ...(r.start !== undefined ? { start: on(r.start) } : {}), ...(r.end !== undefined ? { end: on(r.end) } : {}) }))
  const motion: Motion = { ...m, ...(moves ? { moves } : {}), ...(plays ? { plays } : {}), ...(rules ? { rules } : {}) }
  return JSON.stringify([moves, plays, rules]) === JSON.stringify([m.moves, m.plays, m.rules]) ? o : { ...o, motion }
}
function ripple(tx: Tx, from: number, by: number): string[] {
  const moved: string[] = []
  for (const o of [...tx.objects.values()]) { const next = pushedBack(o, from, by); if (next !== o) (tx.update(o.id, { motion: next.motion }), moved.push(o.id)) }
  for (const m of [...tx.materials.values()]) { const next = pushedBack(m, from, by); if (next !== m) (putMotion(tx, { of: "material", id: m.id }, next.motion), moved.push(m.id)) }
  const s: SceneSettings = pushedBack(tx.scene, from, by), late = (t: number | undefined): boolean => t !== undefined && t >= from - 1e-6, on = (t: number): number => (late(t) ? t + by : t)
  const sounds = s.sounds.some((x) => x.times.some(late)) ? s.sounds.map((x) => (x.times.some(late) ? { ...x, times: x.times.map(on), ...(x.level ? { level: x.level.map(([t, v]) => [on(t), v] as const) } : {}) } : x)) : s.sounds
  const titles = s.titles.some((x) => late(x.start)) ? s.titles.map((x) => (late(x.start) ? { ...x, start: x.start! + by, ...(x.end !== undefined ? { end: x.end + by } : {}) } : x)) : s.titles
  if (s !== tx.scene) moved.push("scene")
  if (sounds !== s.sounds) moved.push("sonidos")
  if (titles !== s.titles) moved.push("rótulos")
  tx.setScene({ ...s, sounds, titles })
  return moved
}

defineOp({
  name: "anim.mark",
  label: "Marcar un momento",
  summary:
    "Le pone nombre a un momento, y ese nombre vale donde se pida un segundo: anim.tween { start: \"golpe\" }, sound.add { start: \"golpe\" }, render { time: \"golpe+0.2\" }, render { video: { from: \"golpe-1\", to: \"final\" } }, y mark('golpe') en una cuenta. Con `camera`, desde ahí el vídeo se ve por esa cámara. Si ya existe, la mueve; con `ripple` se lleva todo lo que empieza de ahí en adelante, para hacer sitio o quitarlo. `remove` la quita. `rename` le cambia el nombre. Sin nada, dice las que hay.",
  params: {
    name: S.str("Nombre de la marca.", { optional: true }),
    time: S.num("En qué segundo. Vale también respecto a otra: \"golpe+1\".", { optional: true, min: 0, max: 3600 }),
    camera: S.ref("Desde ahí, el vídeo va por esta cámara. null, no cambia.", { optional: true, nullable: true }),
    mix: S.num("Con `camera`: se funden en tantos segundos en vez de cortar.", { optional: true, min: 0, max: 60 }),
    note: S.str("Para acordarse de qué pasa ahí.", { optional: true }),
    ripple: S.bool("Al mover una que ya está: lo que empieza ahí o después (animaciones, sonidos, rótulos y las demás marcas) se corre lo mismo.", { default: false }),
    marks: S.arr(S.obj({ name: S.str("Nombre."), time: S.num("Segundo.", { min: 0, max: 3600 }), camera: S.ref("Cámara desde ahí.", { optional: true }), mix: S.num("Segundos de fundido.", { optional: true, min: 0, max: 60 }), note: S.str("Nota.", { optional: true }) }, "Una."), "Varias de una vez.", { optional: true }),
    rename: S.str("Otro nombre para ella. Las cuentas que la nombran lo siguen haciendo.", { optional: true }),
    remove: S.bool("La quita. Lo que ya se puso con su nombre se queda en su segundo, y en una cuenta, igual.", { default: false }),
  },
  examples: [{ name: "golpe", time: 1.4 }, { name: "final", time: "golpe+2", camera: "general" }, { name: "golpe", time: 2, ripple: true }, { marks: [{ name: "entra", time: 0.5 }, { name: "salta", time: 1.75 }] }, { name: "golpe", rename: "impacto" }, { name: "golpe", remove: true }],
  run(tx, p) {
    let marks: Mark[] = [...(tx.scene.marks ?? [])], moved: string[] | undefined
    const names = (): string[] => marks.map((m) => m.name), eye = (id: string, path: string): string => { const o = tx.obj(id); if (!o.camera) throw new KultureError("not_a_mesh", `"${o.id}" no es una cámara.`, { path, hint: `Cámaras: ${[...tx.objects.values()].filter((x) => x.camera).map((x) => x.id).join(", ") || "(ninguna; camera.create)"}.` }); return o.id }
    const put = (q: { name: string; time?: number; camera?: string | null; mix?: number; note?: string }, path: string): void => {
      if (!q.name.trim() || Number.isFinite(Number(q.name)) || /\s*[+-]\s*[\d.]+\s*$/.test(q.name)) throw new KultureError("bad_params", `«${q.name}» no puede ser el nombre de una marca: se leería como un segundo.`, { path: `${path}name`, hint: "Una palabra: golpe, salto-final, plano 2." })
      const old = marks.find((m) => m.name === q.name), time = q.time ?? old?.time
      if (time === undefined) throw new KultureError("bad_params", `«${q.name}» no existe todavía: di en qué segundo va.`, { path: `${path}time`, hint: names().length ? `Hay: ${names().join(", ")}.${suggest(q.name, names())}` : undefined, example: { op: "anim.mark", name: q.name, time: 1.5 } })
      const camera = q.camera === null ? undefined : q.camera !== undefined ? eye(q.camera, `${path}camera`) : old?.camera, mix = q.mix ?? old?.mix, note = q.note ?? old?.note
      if (q.mix && camera === undefined) throw new KultureError("bad_params", "`mix` es el fundido a la cámara de la marca: di cuál con `camera`.", { path: `${path}mix` })
      const next: Mark = { name: q.name, time, ...(camera !== undefined ? { camera } : {}), ...(mix && camera !== undefined ? { mix } : {}), ...(note ? { note } : {}) }
      marks = old ? marks.map((m) => (m === old ? next : m)) : [...marks, next]
    }
    if (p.marks) { if (p.name !== undefined || p.time !== undefined) throw new KultureError("bad_params", "Una con `name` y `time`, o varias con `marks`, no las dos cosas.", { path: "marks" }); (p.marks as Mark[]).forEach((m, i) => put(m, `marks[${i}].`)) }
    else if (p.remove) {
      if (p.name === undefined) throw new KultureError("bad_params", "Di cuál se quita con `name`.", { path: "name" })
      if (!names().includes(p.name)) throw new KultureError("not_found", `No hay ninguna marca «${p.name}».`, { path: "name", hint: `Hay: ${names().join(", ") || "ninguna"}.${suggest(p.name, names())}` })
      const old = marks.find((m) => m.name === p.name)!, hit = remark(tx, p.name, r3(old.time))
      if (hit.length) tx.warnings.push(`«${p.name}» salía en cuentas de ${hit.map((x) => `"${x}"`).join(", ")}: ahora llevan su segundo, ${r3(old.time)}.`)
      marks = marks.filter((m) => m.name !== p.name)
    } else if (p.rename !== undefined) {
      const old = marks.find((m) => m.name === p.name)
      if (!old) throw new KultureError("not_found", `No hay ninguna marca «${p.name ?? ""}» a la que cambiarle el nombre.`, { path: "name", hint: `Hay: ${names().join(", ") || "ninguna"}.${suggest(p.name ?? "", names())}` })
      if (p.rename !== p.name && names().includes(p.rename)) throw new KultureError("duplicate", `Ya hay una marca «${p.rename}».`, { path: "rename", hint: "Otro nombre, o quítala antes con remove: true." })
      put({ ...old, name: p.rename, ...(p.time !== undefined ? { time: p.time } : {}) }, "re")
      marks = marks.filter((m) => m !== old)
      remark(tx, old.name, p.rename)
    } else if (p.name !== undefined) {
      const old = marks.find((m) => m.name === p.name)
      if (p.ripple) {
        if (!old) throw new KultureError("not_found", `No hay ninguna marca «${p.name}» que mover.`, { path: "name", hint: `Hay: ${names().join(", ") || "ninguna"}.${suggest(p.name, names())}` })
        if (p.time === undefined) throw new KultureError("bad_params", "Di a qué segundo se lleva con `time`.", { path: "time" })
        const by = p.time - old.time
        if (by) { moved = ripple(tx, old.time, by); marks = marks.map((m) => (m === old || m.time < old.time - 1e-6 ? m : { ...m, time: Math.max(0, m.time + by) })) }
      }
      put(p as Mark, "")
    } else if (Object.keys(p).some((k) => ["time", "camera", "mix", "note"].includes(k) && p[k] !== undefined)) throw new KultureError("bad_params", "Le falta el nombre: `name`.", { path: "name", example: { op: "anim.mark", name: "golpe", time: 1.4 } })
    marks.sort((a, b) => a.time - b.time)
    const { marks: _, ...rest } = tx.scene
    tx.setScene({})
    tx.scene = marks.length ? { ...rest, marks } : (rest as SceneSettings)
    return { marks: marks.map((m) => ({ ...m, time: r3(m.time) })), ...(moved ? { moved } : {}), sceneLength: r3(timeLength(tx.state)) }
  },
})
