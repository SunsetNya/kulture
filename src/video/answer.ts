// Lo que se contesta de un vídeo: por dónde va, con qué se ha hecho, lo que se sabe de él sin verlo y la hoja con los fotogramas que lo
// cuentan. A quien lo pide le vale para decidir si está bien, y si no, qué cambiar.

import { KultureError } from "../core/errors.ts"
import { Canvas } from "../look/png.ts"
import { r3 } from "../math/vec.ts"
import type { Soundtrack } from "../sound/track.ts"
import { type Shoot, sketched } from "./shoot.ts"

export type Filmed = {
  readonly job: string
  readonly agent: string
  readonly document: string
  readonly seq: number
  readonly quality: string
  readonly shoot: Shoot
  /** Lo que hay que decir de cómo se ha pedido. */
  readonly notes: readonly string[]
  /** De qué capa es, si es una de varias; y todas, en el orden en que se hacen. */
  readonly layer?: string
  readonly series?: readonly Filmed[]
}

/** Con qué se quita el parpadeo que deje cada calidad. */
const MORE: Record<string, object> = { preview: { quality: "normal" }, draft: { quality: "normal" }, normal: { quality: "high" }, high: { samples: 1024 } }
/** Los fotogramas que caben en una hoja. */
const MOST = 16

const span = (s: number): string => (s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`)

/** Los fotogramas que se quieren ver: una lista de segundos de la escena o un tramo. Sin decir, los que mejor lo cuentan. */
function wanted({ watch, order: { shot } }: Shoot, times: unknown): number[] {
  if (times === undefined) return watch.chosen()
  const example = { job: "v1", times: { from: 1, to: 1.5 } }, num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
  if (Array.isArray(times) && times.length && times.length <= MOST && times.every(num)) return watch.nearest(times)
  const q = times && typeof times === "object" && !Array.isArray(times) ? (times as Record<string, unknown>) : {}, { from = shot.from, to = shot.to, count = 8 } = q
  if (!Object.keys(q).length || !Object.keys(q).every((k) => ["from", "to", "count"].includes(k)) || !num(from) || !num(to) || to < from || !num(count) || count < 1 || count > MOST)
    throw new KultureError("bad_params", `\`times\` son segundos del vídeo, hasta ${MOST}: [1, 1.2], o un tramo { from, to, count }.`, { path: "times", received: times, example })
  const [a, b] = watch.nearest([from, to]).length > 1 ? watch.nearest([from, to]) : [watch.nearest([from])[0], watch.nearest([from])[0]], n = Math.min(Math.round(count), b - a + 1)
  return [...new Set(Array.from({ length: n }, (_, k) => Math.round(a + ((b - a) * k) / Math.max(1, n - 1))))]
}

/** A lo que va mal en la imagen se le añade lo que no se va a poder leer. */
function withTitles({ titles }: Shoot, report: ReturnType<Shoot["watch"]["report"]>): object {
  if (!titles) return report
  const wrong = titles.notes.map((n) => ({ what: `rótulo: ${n.what}`, t: r3(n.t), title: n.id, why: n.why, ...(n.try ? { try: n.try } : {}) }))
  return { ...report, problems: [...report.problems, ...wrong].sort((x, y) => x.t - y.t) }
}
/** Lo que se oye, en números. */
export const soundInfo = (t: Soundtrack): Record<string, unknown> => ({
  sounds: t.sounds.filter((x) => Number.isFinite(x.lufs)).map((x) => x.id), loudness: Number.isFinite(t.lufs) ? r3(t.lufs) : null, ...(t.held < -0.5 ? { peaksHeld: r3(t.held) } : {}), ...(t.quiet.length ? { silent: t.quiet.slice(0, 8).map(([a, b]) => [r3(a), r3(b)]) } : {}), ...(t.warnings.length ? { warnings: t.warnings } : {}),
})
/** La hoja y los números. */
export function answerFor({ shoot, job, seq, quality, notes, layer, series }: Filmed, times?: unknown): { ok: boolean; status: string; job: string; file?: string; png: Buffer; info: Record<string, unknown> } {
  const { order, watch, status } = shoot, { shot, width, height, render } = order, fps = shot.fps[0] / shot.fps[1], some = watch.notes.length > 0, warnings = [...notes, ...shoot.warnings]
  let sheet: Canvas, shown: number[]
  if (some) {
    const pick = wanted(shoot, times)
    sheet = watch.sheet(pick)
    shown = pick.map((i) => r3(watch.notes[i].t))
  } else {
    // Aún no hay nada calculado: el primero y el de en medio, dibujados, ya dicen si el encuadre vale
    const pick = [...new Set([0, shot.frames >> 1])], k = Math.min(1, 640 / width), size = { width: Math.max(16, Math.round(width * k)), height: Math.max(16, Math.round(height * k)) }
    sheet = new Canvas(pick.length * size.width + (pick.length - 1) * 2, size.height, [16, 18, 22])
    pick.forEach((i, n) => {
      const one = sketched({ shot, ...size }, i).canvas
      one.text(`${shot.time(i).toFixed(2)} s, boceto`, 8, 6, [255, 255, 255], [16, 18, 22])
      sheet.paste(one, n * (size.width + 2), 0)
    })
    shown = pick.map((i) => r3(shot.time(i)))
    if (status === "running") warnings.push("Aún no hay ningún fotograma: la hoja son dos bocetos del plano, para ver el encuadre.")
  }
  const { left } = shoot
  if (status === "running") warnings.push(`Sigue rodando: ${watch.notes.length} de ${shot.frames} fotogramas${left === null ? "" : `, quedan unos ${span(left)}`}. Pregunta cómo va con render { job: "${job}" }; lo paras con render { job: "${job}", cancel: true }.`)
  if (status === "done" && /\.gif$/i.test(order.file) && order.state.scene.sounds.length) warnings.push("Un GIF no lleva sonido: para eso, .mp4.")
  if (shoot.resumed) warnings.push(`${shoot.resumed} fotogramas ya estaban hechos de otra vez: ha seguido por ahí.`)
  if (shoot.truncated) warnings.push(`Cortado por tiempo: ${watch.notes.length} de ${shot.frames} fotogramas. Pídelo igual otra vez y sigue por donde iba.`)
  if (status === "cancelled" && render && some) warnings.push("Lo hecho se guarda: si pides otra vez el mismo vídeo, sigue por donde iba.")
  const more = MORE[quality]
  return {
    ok: series ? series.every((f) => f.shoot.status !== "failed") : status !== "failed", status, job, ...(status === "done" ? { file: order.file } : {}), png: sheet.toPNG(),
    info: {
      ...(series ? { layer, layers: series.map((f) => ({ name: f.layer, job: f.job, status: f.shoot.status, frames: f.shoot.frames, file: f.shoot.order.file, ...(f.shoot.error ? { error: f.shoot.error } : {}) })) } : {}),
      video: {
        seconds: r3(shot.frames / fps), fps: r3(fps), size: [width, height], frames: { done: watch.notes.length, of: shot.frames }, loops: shot.loop,
        ...(shot.turn ? { turntable: shot.turn } : {}), ...(shoot.bytes ? { MB: Math.round(shoot.bytes / 1e4) / 100 } : {}),
      },
      scene: { from: r3(shot.from), to: r3(shot.to) },
      // Lo que hay que saber para ponerla en un juego
      ...(order.tiles ? { tiles: { ...order.tiles, frames: shot.frames, fps: r3(fps), loops: shot.loop, image: [width * order.tiles.columns, height * order.tiles.rows], order: "de izquierda a derecha y de arriba abajo" } } : {}),
      ...(shoot.track ? { sound: soundInfo(shoot.track) } : status !== "done" && order.state.scene.sounds.length && !order.mute ? { sound: { sounds: order.state.scene.sounds.map((s) => s.id), note: "Se pone al acabar." } } : {}),
      ...(shot.cuts.length ? { cuts: shot.cuts.map((c) => ({ at: r3(shot.time(c.frame)), camera: c.camera, ...(c.mix ? { mix: r3((2 * c.mix) / fps) } : {}) })) } : {}),
      camera: shot.camera ? shot.camera : { auto: true, ...(shot.follows ? { follows: [...shot.cast.keys()] } : {}) },
      ...(render ? { samples: render.gpuSamples ?? render.samples, shutter: render.shutter, ...(shoot.evs.length ? { exposure: { ev: shoot.evs.length === 1 ? shoot.evs[0] : shoot.evs, fixed: true } } : {}), device: shoot.device } : order.ink ? { drawn: true, hold: order.ink.hold, device: shoot.device } : { device: "boceto" }),
      spent: Math.round(shoot.seconds * 10) / 10, ...(left === null ? {} : { left: Math.round(left) }),
      ...(some ? withTitles(shoot, watch.report({ fps, loop: shot.loop && status === "done" && !shoot.truncated, ...(shoot.evs.length === 1 ? { ev: shoot.evs[0] } : {}), ...(more ? { more } : {}), ...(order.ink ? { hold: order.ink.hold } : {}) })) : {}),
      ...(shot.fade ? { fade: { in: shot.fade.in, out: shot.fade.out } } : {}),
      sheet: shown, documentSeq: seq,
      ...(shoot.error ? { error: shoot.error } : {}),
      ...(warnings.length ? { warnings } : {}),
    },
  }
}
