// Marcar un dibujo o un texto en una superficie, y hundirlo o sacarlo: grabados, relieves, rótulos, juntas de paneles, surcos. Aquí se decide dónde
// cae; el corte está en src/mesh/imprint.ts. La orden lo deja hecho en la malla; como modificador, el dibujo se puede cambiar después.

import { type Vec3, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { type Spec, S } from "../core/schema.ts"
import { type Obj, flatOf, isPosed, neutralMesh, restTriangles, worldMatrix } from "../core/doc.ts"
import { type Modifier, evaluate, forgetSteps, noted } from "../core/modifiers.ts"
import { liveTrouble } from "../core/live.ts"
import { KultureError } from "../core/errors.ts"
import { OUTLINE_HELP, readOutline } from "../mesh/outline.ts"
import { Probe } from "../query/probe.ts"
import { type Frame, findSpot, innerNote, roundness, sinkAt, turned, upright } from "../query/spot.ts"
import { tracedLoops } from "../ref/trace.ts"
import { crossingsOf, meshInfo, placesOf, slotFor } from "./util.ts"

type Imprint = Extract<Modifier, { type: "imprint" }>

export const imprintParams: Record<string, Spec> = {
  outline: S.any(`Qué se marca, en metros y con su [0, 0] en el punto donde va: ${OUTLINE_HELP}.`),
  facing: S.any('Lado del objeto donde va: "-y" o "front" (el frente), "+z" o "top"… o una dirección [x, y, z] del mundo. Por defecto, el frente.', { optional: true }),
  at: S.vec3("Punto del mundo donde va su [0, 0]; se lleva a la superficie. Sin él, el centro de ese lado.", { optional: true }),
  turn: S.num("Grados que se gira, en contra del reloj.", { default: 0 }),
  depth: S.num("Metros que se hunde (negativo) o sale (positivo). Sin él queda al ras: una región que se puede pintar, extruir, quitar…", { optional: true }),
  wrap: S.bool("Enrollarlo en una superficie redonda (true) o proyectarlo de frente (false). Por defecto lo decide la curva de la superficie.", { optional: true }),
  through: S.bool("Marcar también lo que mira hacia el otro lado: las dos caras de una chapa.", { default: false }),
  faces: S.faces("Solo en estas caras."),
  tag: S.str("Región de lo marcado; si se hunde o sale, sus paredes quedan en <tag>.side.", { default: "imprint" }),
  material: S.mat("Material de lo marcado, con sus paredes.", { optional: true }),
}

const UNITS: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
/** Un dibujo con su sitio en un objeto. `old`: el que se cambia; si no se dice otro sitio, sigue en el suyo. */
export function imprintOf(tx: Tx, o: Obj, p: Record<string, any>, old?: Imprint): Imprint {
  const drawing = old && p.outline === old.outline ? old.drawing : readOutline(p.outline, "outline", (x, at) => tracedLoops(tx.state, x, at)), xs = drawing.flatMap((r) => r.outer.map(([x]) => x)), width = Math.max(...xs) - Math.min(...xs)
  let stamp = old?.stamp
  if (!stamp || p.at !== undefined || p.facing !== undefined || (p.turn !== old!.turn && !(stamp.radius && stamp.turn !== undefined)) || p.wrap !== old!.wrap || p.through !== old!.through) {
    const world = worldMatrix(tx.state, o), tri = restTriangles(o), probe = new Probe(tri.positions, tri.normals, world)
    let centre: Vec3, out: Vec3, span: number
    if (stamp && p.at === undefined && p.facing === undefined) {
      const back = m4.mul(world, m4.invert(stamp.to))
      centre = [back[12], back[13], back[14]]
      out = v3.norm(v3.cross(m4.dir(back, UNITS[0]), m4.dir(back, UNITS[1])))
      span = v3.len(boxSpan(probe.positions))
    } else {
      const s = findSpot(probe, o.id, p.facing, p.at)
      if (s.far) tx.warnings.push(`"${o.id}" queda a ${r3(s.touch.t)} m del punto pedido: el dibujo va en el sitio más cercano, ${JSON.stringify(rv(s.touch.point))}.`)
      if (s.inner) tx.warnings.push(innerNote(o.id, "el dibujo"))
      if (isPosed(o)) tx.warnings.push(`"${o.id}" está posado: el dibujo se coloca sobre su forma en reposo, y va con ella.`)
      centre = s.touch.point
      out = s.out
      span = s.span
    }
    const up = upright(out), f: Frame = turned({ centre, up, right: v3.cross(up, out), out }, p.turn)
    const radius = p.wrap === false || (p.through && !p.wrap) ? 0 : roundness(sinkAt(probe, f, span), width, p.wrap)
    if (p.wrap && !radius) throw new KultureError("no_effect", `La superficie de "${o.id}" no es redonda ahí: no hay nada alrededor de lo que enrollar el dibujo.`, { path: "wrap", hint: "Quita `wrap` para proyectarlo de frente, o gíralo (`turn`) si la curva va en la otra dirección." })
    if (radius && width > 2 * Math.PI * radius) throw new KultureError("bad_params", `El dibujo mide ${r3(width)} m de ancho y la vuelta entera son ${r3(2 * Math.PI * radius)}: no cabe.`, { path: "outline", hint: "Hazlo más pequeño." })
    stamp = { to: m4.mul(m4.invert([...f.right, 0, ...f.up, 0, ...out, 0, ...centre, 1]), world), ...(radius ? { radius } : {}), unit: v3.len(m4.dir(m4.invert(world), out)), turn: p.turn }
  }
  const pick = Object.fromEntries(["depth", "wrap", "faces"].flatMap((k) => (p[k] === undefined || (k === "depth" && !p[k]) ? [] : [[k, p[k]]])))
  return { type: "imprint", outline: p.outline, drawing, stamp, turn: p.turn, through: p.through, tag: p.tag, ...pick, ...(p.material !== undefined ? { slot: slotFor(tx, o.id, p.material) } : old?.slot !== undefined ? { slot: old.slot } : {}) }
}
function boxSpan(P: ArrayLike<number>): Vec3 {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < P.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i])
    hi[i % 3] = Math.max(hi[i % 3], P[i])
  }
  return v3.sub(hi, lo)
}

/** Lo que conviene saber de cómo ha quedado; avisa si parte del dibujo cae fuera. `i`: qué modificador es. */
export function imprinted(tx: Tx, o: Obj, i: number): Record<string, unknown> {
  const m = o.modifiers[i] as Imprint, { covered, failed, faces } = noted(o.mesh!, o.modifiers, i, o.smooth) as { covered: number; failed: number; faces: number }
  if (covered < 0.98) tx.warnings.push(`Solo cae en "${o.id}" el ${Math.round(covered * 100)} % del dibujo: el resto queda fuera de la superficie, o en caras de canto o tapadas.`)
  if (failed) tx.warnings.push(`En ${failed} cara${failed > 1 ? "s" : ""} de "${o.id}" el contorno se cruza consigo mismo: ${failed > 1 ? "quedan" : "queda"} sin marcar.`)
  const back = m4.mul(worldMatrix(tx.state, o), m4.invert(m.stamp.to))
  // Más hondo que la pared, o encima de otro grabado
  const crossed = m.depth ? (crossingsOf(evaluate(o.mesh!, o.modifiers.slice(0, i + 1), o.smooth).mesh, `${m.tag}.side`, 20_000)?.spots ?? []) : []
  if (crossed.length) tx.warnings.push(`${m.depth! < 0 ? `El grabado de ${r3(-m.depth!)} m atraviesa la pared de "${o.id}", o pisa otro dibujo,` : `El relieve se mete en otra parte de "${o.id}"`} ${placesOf(crossed)}. ${m.depth! < 0 ? "Pon menos `depth` que grosor tiene la pared, o llévalo a otro sitio con `at`." : "Baja `depth` o llévalo a otro sitio con `at`."}`)
  return { region: m.tag, marked: faces, covered: r3(covered), at: rv([back[12], back[13], back[14]]), ...(crossed.length ? { crosses: crossed.length } : {}), ...(m.stamp.radius ? { wrapped: true, radius: r3(m.stamp.radius) } : {}) }
}

export const IMPRINT_EXAMPLES = [
  { target: "botella", outline: { text: "ACEITE", size: 0.02 }, at: [0, -0.04, 0.12], depth: -0.001 },
  { target: "puerta", outline: { line: [[-0.3, 0.8], [-0.3, -0.8], [0.3, -0.8], [0.3, 0.8]], width: 0.008, closed: true }, depth: -0.004, tag: "junta" },
  { target: "moneda", outline: { star: 5, radius: 0.008 }, facing: "top", depth: 0.0006, material: "oro" },
]

defineOp({
  name: "mesh.imprint",
  label: "Marcar un dibujo",
  summary:
    "Marca un dibujo o un texto en una superficie, plana o curva, cortando sus caras por el contorno. Con `depth` lo graba (negativo) o lo saca en relieve (positivo); sin él, deja una región que se puede pintar, extruir o quitar. Rótulos, logotipos, juntas de paneles, surcos, teclas. Para poder cambiar el dibujo después, modifier.add { type: 'imprint' } con lo mismo.",
  params: { target: S.ref("Objeto de malla."), ...imprintParams },
  examples: IMPRINT_EXAMPLES,
  run(tx, p) {
    const mod = imprintOf(tx, tx.meshObj(p.target), p), o = tx.meshObj(p.target), done: Obj = { ...o, modifiers: [mod] }, trouble = liveTrouble(tx.state, done)
    if (trouble?.error) throw trouble.error
    const told = imprinted(tx, done, 0), mesh = neutralMesh(done)
    tx.update(o.id, { mesh, pattern: flatOf(done) })
    forgetSteps(o.mesh)
    tx.focus(told.at as Vec3)
    return { id: o.id, ...told, ...meshInfo(mesh) }
  },
})
