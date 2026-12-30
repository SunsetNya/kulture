// Cosas que se mueven al ritmo de lo que suena: sound(), beat() y beats() en las cuentas (src/sound/pulse.ts).

import { test } from "node:test"
import assert from "./asegura.ts"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { RATE } from "../src/sound/aac.ts"
import { BANDS, chosen, hitsBy, levelAt } from "../src/sound/pulse.ts"
import { writeWAV } from "../src/sound/wav.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-ritmo-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const SONG = { op: "sound.music", name: "musica", tempo: 120, parts: [{ play: "kick", notes: "x:1 x:1 x:1 x:1 | x:1 x:1 x:1 x:1" }, { play: "hat", notes: "r:0.5 x:0.5 r:0.5 x:0.5 r:0.5 x:0.5 r:0.5 x:0.5 | r:0.5 x:0.5 r:0.5 x:0.5 r:0.5 x:0.5 r:0.5 x:0.5" }, { play: "strings", notes: "p d3+a3:4 | f3+c4:4" }] }
/** En qué segundos da un golpe. */
function strikes(k: Kulture, band: string, to: number): number[] {
  const { scene } = k.doc.state, on = chosen(scene, "musica")!, out: number[] = []
  let was = 0
  for (let t = 0; t < to; t += 0.004) { const { count, ago } = hitsBy(scene, on, BANDS[band]!, t); if (count > was) out.push(t - ago); was = count }
  return out
}
const close = (a: readonly number[], b: readonly number[], e: number): void => { assert.equal(a.length, b.length, `${a.map((x) => x.toFixed(2))} y tenían que ser ${b}`); a.forEach((x, i) => assert.ok(Math.abs(x - b[i]!) < e, `${x} y no ${b[i]}`)) }

test("los golpes graves son los del bombo y los agudos, los del platillo, cada uno en su sitio", () => {
  const k = fresh()
  go(k, SONG)
  close(strikes(k, "low", 3.9), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], 0.025)
  close(strikes(k, "high", 3.9).filter((t) => t > 0.1), [0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75], 0.025)
  // Más tarde, repetida, y a la mitad de su tiempo
  go(k, { op: "sound.delete", id: "musica" }, { ...SONG, start: 1, loop: true })
  close(strikes(k, "low", 6.9), Array.from({ length: 12 }, (_, i) => 1 + i / 2), 0.03)
  go(k, { op: "sound.slow", start: 1.9, end: 9, rate: 0.5, into: 0.01, back: 0.01 })
  const slow = strikes(k, "low", 6)
  close(slow.slice(0, 2), [1, 1.5], 0.03)
  close(slow.slice(3, 5).map((t, i) => t - slow[2 + i]!), [1, 1], 0.05)
})

test("una caja late con el bombo, bota en cada golpe y cambia de color; sin la música, se está quieta", () => {
  const k = fresh()
  go(k, SONG, { op: "mesh.box", name: "caja", size: 1, at: [0, 0, 1] }, { op: "light.create", name: "foco", type: "point", at: [0, 0, 3] }, { op: "anim.drive", target: "caja", set: { scale: "1 + 0.5 * sound('musica', 'low')", position: "value + [0, 0, beat('musica', 'low')]" } }, { op: "anim.drive", target: "foco", set: { power: "100 * (1 + beats('musica', 'low') % 2)" } })
  const at = (t: number): any => { const s = stateAtTime(k.doc.state, t); return { s: s.objects.get("caja")!.s[0]!, z: s.objects.get("caja")!.t[2], power: s.objects.get("foco")!.light!.power } }
  for (const beat of [0.5, 1, 2.5]) {
    const on = at(beat + 0.03), off = at(beat + 0.4)
    assert.ok(on.s > 1.3 && off.s < 1.12, `en el golpe ${on.s}, y luego ${off.s}`)
    assert.ok(on.z > 1.6 && off.z < 1.1, `en el golpe ${on.z}, y luego ${off.z}`)
  }
  assert.deepEqual([0.1, 0.6, 1.1, 1.6].map((t) => at(t).power), [200, 100, 200, 100])
  go(k, { op: "material.create", name: "luz" }, { op: "anim.drive", material: "luz", set: { color: "['#ff0000', '#00ff00'][beats('musica', 'low') % 2]" } })
  assert.deepEqual([0.1, 0.6].map((t) => stateAtTime(k.doc.state, t).materials.get("luz")!.color), ["#00ff00", "#ff0000"])
  // La escena dura lo que la música, aunque no se mueva nada más
  assert.ok(timeLength(k.doc.state) >= 4 && timeLength(k.doc.state) <= 5.5, `${timeLength(k.doc.state)}`)
  // Callada, nada: y si no hay ninguno que se llame así, se dice al ponerla
  assert.ok(at(9).s < 1.001)
  const bad = k.do({ ops: [{ op: "anim.drive", target: "caja", set: { scale: "1 + sound('cancion')" } }] } as any) as any
  assert.match(JSON.stringify(bad.error), /No hay ningún sonido «cancion»/)
  assert.match(JSON.stringify((k.do({ ops: [{ op: "anim.drive", target: "caja", set: { scale: "1 + sound('musica', 'graves')" } }] } as any) as any).error), /low, mid, high/)
})

test("un archivo también vale: un tono que sube y baja da su forma, de 0 a 1", () => {
  const k = fresh(), n = RATE * 2, x = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 80 * i) / RATE) * Math.max(0, Math.sin((Math.PI * i) / RATE)))
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  writeFileSync(join(k.root, "proyectos", "tono.wav"), writeWAV({ rate: RATE, channels: [x, x] }))
  go(k, { op: "sound.add", name: "tono", file: "tono.wav", start: 1 })
  const { scene } = k.doc.state, level = (t: number, band = "low"): number => levelAt(scene, chosen(scene)!, BANDS[band]!, t)
  assert.ok(level(0.9) === 0 && level(1.5) > 0.95 && Math.abs(level(1.25) - Math.SQRT1_2) < 0.05 && level(2.6) < 0.1, `${[0.9, 1.25, 1.5, 2.6].map((t) => level(t))}`)
})

test("al cambiar la música, un vídeo que la escucha se vuelve a hacer; uno que no, no", async () => {
  const film = async (listens: boolean): Promise<string> => {
    const k = fresh(), o = { video: { from: 0, to: 0.25, fps: 12 }, samples: 2, threads: 0, width: 64, aspect: "16:9", denoise: false, exposure: 0, device: "cpu", wait: true, file: "v/" }
    go(k, SONG, { op: "mesh.box", name: "caja", size: 1 }, { op: "anim.tween", target: "caja", turn: 20, duration: 0.25 }, ...(listens ? [{ op: "anim.drive", target: "caja", set: { scale: "1 + sound('musica')" } }] : []))
    await k.render(o as any)
    go(k, { ...SONG, tempo: 90 })
    const r = await k.render(o as any) as any
    assert.ok(existsSync(join(k.root, "proyectos", "v", "00001.png")) && readFileSync(join(k.root, "proyectos", "v", "00001.png")).length > 0)
    await k.close()
    return (r.info.warnings ?? []).join(" ")
  }
  assert.match(await film(true), /La escena ha cambiado/)
  assert.doesNotMatch(await film(false), /La escena ha cambiado/)
})
