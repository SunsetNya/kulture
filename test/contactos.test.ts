// Contactos medidos sobre las superficies, no sobre las cajas envolventes.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { isShown, worldBox } from "../src/core/doc.ts"
import { columnVolume, placed, sharedVolume, surfaceDistance } from "../src/query/contact.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const contacts = (k: Kulture, q: Record<string, unknown> = {}) => k.ask({ what: "contacts", ...q }) as any
const pair = (c: any, a: string, b: string) => c.pairs.find((p: any) => (p.a === a && p.b === b) || (p.a === b && p.b === a))

test("una taza apoyada toca la mesa; separada, flota y dice cuánto", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [1, 0.6, 0.04], at: [0, 0, 0.02] }, { op: "mesh.cylinder", name: "taza", radius: 0.04, height: 0.1, on: { object: "mesa", side: "top" } }] })
  let c = contacts(k)
  assert.equal(pair(c, "mesa", "taza")?.state, "tocan")
  assert.deepEqual(c.floating, [])

  k.do({ ops: [{ op: "object.transform", target: "taza", move: [0, 0, 0.021] }] })
  c = contacts(k)
  assert.equal(c.pairs.length, 0)
  assert.deepEqual(c.floating, ["taza"])
  assert.equal(c.nearest.taza.to, "mesa")
  assert.ok(Math.abs(c.nearest.taza.gap - 0.021) < 1e-4, `hueco ${c.nearest.taza.gap}`)
  const m = k.ask({ what: "measure", a: "taza", b: "mesa" }) as any
  assert.equal(m.surface.state, "separadas")
  assert.ok(Math.abs(m.surface.distance - 0.021) < 1e-4)
})

test("lo que se mete dentro de otro dice cuánto volumen y dónde", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [1, 0.6, 0.04], at: [0, 0, 0.02] }, { op: "mesh.cylinder", name: "taza", radius: 0.04, height: 0.1, segments: 64, on: { object: "mesa", side: "top", gap: -0.01 } }] })
  const p = pair(contacts(k), "mesa", "taza")
  assert.equal(p.state, "se atraviesan")
  const esperado = Math.PI * 0.04 ** 2 * 0.01 * 1e6
  assert.ok(Math.abs(p.volumeCm3 - esperado) / esperado < 0.01, `${p.volumeCm3} cm³ frente a ${esperado.toFixed(2)}`)
  assert.deepEqual([p.zone.min[2], p.zone.max[2]], [0.03, 0.04])
})

test("las cajas que se cruzan sin tocarse ya no cuentan como contacto", () => {
  const k = fresh()
  // Una bola bajo un arco: su caja está dentro de la del arco, pero no lo toca
  k.do({ ops: [
    { op: "mesh.box", name: "arco", size: [2, 0.4, 2], anchor: "bottom" },
    { op: "mesh.box", name: "hueco", size: [1.6, 1, 1.8], at: [0, 0, -0.01], anchor: "bottom" },
    { op: "mesh.boolean", target: "arco", tool: "hueco", mode: "difference" },
    { op: "mesh.sphere", name: "bola", radius: 0.1, at: [0, 0, 0.9] },
    // Dos esferas en diagonal: las cajas se cruzan, las superficies están a 21 cm
    { op: "mesh.sphere", name: "a", radius: 0.5, at: [3, 0, 0.5] },
    { op: "mesh.sphere", name: "b", radius: 0.5, at: [3.7, 0.7, 1.2] },
  ] })
  const c = contacts(k)
  assert.equal(c.pairs.length, 0, JSON.stringify(c.pairs))
  assert.deepEqual(c.floating.sort(), ["b", "bola"])
  assert.equal(c.nearest.bola.to, "arco")
  assert.ok(Math.abs(c.nearest.bola.gap - 0.7) < 0.005)
  assert.ok(Math.abs(c.nearest.b.gap - (Math.sqrt(3 * 0.49) - 1)) < 0.01)
})

test("una malla abierta (un plano de suelo) también toca", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [4, 4] }, { op: "mesh.box", name: "caja", size: 0.5, at: [0, 0, 0.25] }] })
  assert.equal(pair(contacts(k), "suelo", "caja")?.state, "tocan")
})

test("avisa de lo que asoma por debajo del suelo (los nervios del soporte)", () => {
  const k = fresh()
  k.do({ ops: [
    { op: "mesh.box", name: "base", size: [0.36, 0.14, 0.03], anchor: "bottom" },
    // Una caja girada 45° cuyo pico baja 9 mm del suelo, como los nervios de la demostración
    { op: "mesh.box", name: "nervio", size: [0.058, 0.016, 0.058], rotate: [0, 45, 0], at: [0.085, 0, 0.032] },
    { op: "mesh.boolean", target: "base", tool: "nervio", mode: "union" },
    // Una caja centrada en el origen (mitad abajo, a propósito) no se marca
    { op: "mesh.box", name: "centrada", size: 0.2, at: [2, 0, 0] },
  ] })
  const c = contacts(k)
  assert.equal(c.belowGround?.length, 1)
  assert.equal(c.belowGround[0].id, "base")
  assert.ok(Math.abs(c.belowGround[0].depth - (0.058 * Math.SQRT1_2 - 0.032)) < 2e-4, `${c.belowGround[0].depth}`)
  // Apoyarla en el suelo lo arregla
  assert.equal((k.do({ ops: [{ op: "scene.ground", target: "base" }] }) as any).ok, true)
  assert.equal(contacts(k).belowGround, undefined)
})

test("las copias giradas, estiradas y en espejo se miden igual que si cada una tuviera su malla", () => {
  // Las copias comparten el árbol de su malla; al aplicar la transformación cada una pasa a tener la suya
  const build = (own: boolean) => {
    const k = fresh(), ops: any[] = [{ op: "mesh.sphere", name: "p", radius: 0.5, segments: 20, rings: 12, at: [0, 0, 0] }]
    for (let i = 1; i < 14; i++) ops.push({ op: "object.duplicate", target: "p", name: `c${i}`, move: [(i % 5) * 0.8, Math.floor(i / 5) * 0.78, (i % 3) * 0.21] }, { op: "object.transform", target: `c${i}`, rotate: [i * 23, i * 41, i * 7], scale: i % 4 === 1 ? [-1.2, 0.7, 1] : [1, 1 + i / 20, 0.8] })
    if (own) for (let i = 1; i < 14; i++) ops.push({ op: "object.apply", target: `c${i}` })
    const r = k.do({ ops }) as any
    assert.ok(r.ok, JSON.stringify(r.error))
    const objs = [...k.doc.state.objects.values()]
    return objs.flatMap((a, i) => objs.slice(i + 1).map((b) => ({ ids: `${a.id} ${b.id}`, gap: surfaceDistance(k.doc.state, a, b)!.distance, v: sharedVolume(k.doc.state, a, b)?.volume ?? 0 })))
  }
  const a = build(false), b = build(true)
  assert.ok(a.filter((x) => x.gap === 0).length > 8 && a.filter((x) => x.gap > 0.05).length > 8, "hay de las dos clases")
  a.forEach((x, i) => {
    assert.ok(Math.abs(x.gap - b[i].gap) < 1e-9, `${x.ids}: hueco ${x.gap} y ${b[i].gap}`)
    assert.ok(Math.abs(x.v - b[i].v) < 1e-9, `${x.ids}: volumen ${x.v} y ${b[i].v}`)
  })
})

test("con muchas caras el volumen se mide por columnas, y si la zona es diminuta, exacto", () => {
  const k = fresh(), R = 0.3
  k.do({ ops: [{ op: "mesh.sphere", name: "a", radius: R, segments: 96, rings: 64 }, { op: "mesh.sphere", name: "b", radius: R, segments: 96, rings: 64 }, { op: "mesh.box", name: "hueca", size: [1, 1, 1], at: [5, 0, 0] }] })
  const o = (id: string) => k.doc.state.objects.get(id)!, P = (id: string) => placed(k.doc.state, o(id))
  assert.ok(P("a").tree.n + P("b").tree.n > 6000)
  const lens = (d: number) => (Math.PI * (2 * R - d) ** 2 * (d * d + 4 * d * R)) / (12 * d)
  // Una de las dos, en espejo. Las dos tienen caras planas: miden siempre algo menos que la esfera de la fórmula
  assert.ok((k.do({ ops: [{ op: "object.transform", target: "b", scale: [-1, 1, 1] }] }) as any).ok)
  const place = (at: number[]) => {
    const t = o("b").t, r = k.do({ ops: [{ op: "object.transform", target: "b", move: at.map((v, i) => v - t[i]) }] }) as any
    assert.ok(r.ok, JSON.stringify(r.error))
  }
  for (const d of [0.1, 0.35, 0.5, 0.58]) for (const dir of [[1, 0, 0], [0.6, 0, 0.8], [0.48, 0.6, 0.64]]) {
    place([d * dir[0], d * dir[1], d * dir[2]])
    const c = columnVolume(P("a"), P("b"))!
    assert.ok(c.volume / lens(d) < 1.005 && c.volume / lens(d) > (d > 0.55 ? 0.955 : 0.985), `a ${d} m: ${c.volume} y ${lens(d)}`)
    // La zona común, también: su ancho por el eje que une los centros
    if (dir[0] === 1) assert.ok(Math.abs(c.max[0] - c.min[0] - (2 * R - d)) < 0.05 * (2 * R - d) + 0.01, `zona a ${d} m`)
  }
  // Apenas se rozan en diagonal: en las columnas no se ve casi nada, y quien responde es la cuenta exacta
  const d = 2 * R - 0.0006, s = d / Math.sqrt(3)
  place([s, s, s])
  assert.equal(columnVolume(P("a"), P("b")), null)
  const v = sharedVolume(k.doc.state, o("a"), o("b"))!.volume
  assert.ok(v > 0.3 * lens(d) && v < 1.1 * lens(d), `${v} y ${lens(d)}`)
})

test("una rendija de centésimas de milímetro se mide, y dentro de un guion sin redondear", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), gap = 0.0000304
  assert.ok((k.do({ ops: [{ op: "mesh.box", name: "a", size: 0.1 }, { op: "mesh.box", name: "b", size: 0.1, at: [0.1 + gap, 0, 0] }] } as any) as any).ok)
  assert.equal((k.ask({ what: "measure", a: "a", b: "b" }) as any).surface.distance, 0.00003)
  const r = k.do({ script: 'return ask({ what: "measure", a: "a", b: "b" }).surface.distance' } as any) as any
  assert.ok(Math.abs(r.value - gap) < 2e-9, `${r.value}`)
})

test("contactos de un grupo: mira lo que lleva dentro, entre ello y con lo de fuera", () => {
  const k = fresh()
  const r = k.do({ script: 'group("g", () => { mesh.box("a", { size: 0.2, at: [0, 0, 0.5] }); mesh.box("b", { size: 0.2, at: [0.1, 0, 0.5] }) }); mesh.box("c", { size: 0.2, at: [-0.2, 0, 0.5] }); mesh.box("lejos", { size: 0.2, at: [3, 0, 0.5] }); mesh.box("otra", { size: 0.2, at: [3.1, 0, 0.5] })' } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const c = contacts(k, { object: "g" })
  assert.equal(pair(c, "a", "b")?.state, "se atraviesan"); assert.equal(pair(c, "a", "c")?.state, "tocan"); assert.equal(pair(c, "lejos", "otra"), undefined)
  k.do({ ops: [{ op: "object.delete", target: "b" }, { op: "object.delete", target: "c" }] } as any)
  assert.deepEqual(contacts(k, { object: "g" }).floating, ["a"])
})

test("en una lista, «x» y «x.2» son esas dos, aunque el nombre repetido lleve a la última", () => {
  const k = fresh(), r = k.do({ script: 'mesh.box("x", { size: 0.1 }); mesh.box("x", { size: 0.1, at: [1, 0, 0] }); material.create("m", {}); material.assign(["x", "x.2"], { material: "m" })' } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error)); assert.deepEqual(["x", "x.2"].map((id) => k.doc.state.objects.get(id)!.materials[0]), ["m", "m"])
})

test("unir copias con el molde escondido deja a la vista el resultado; todo escondido, sigue escondido", () => {
  const k = fresh(), ops = (...o: object[]) => { const r = k.do({ ops: o } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)) }
  ops({ op: "mesh.box", name: "molde", size: 0.1 }, { op: "mesh.box", name: "copia", size: 0.1, at: [1, 0, 0] }, { op: "object.set", target: "molde", visible: false }, { op: "object.join", target: ["molde", "copia"] })
  assert.equal(k.doc.state.objects.get("molde")!.visible, true)
  ops({ op: "mesh.box", name: "x", size: 0.1 }, { op: "mesh.box", name: "y", size: 0.1 }, { op: "object.set", target: "x", visible: false }, { op: "object.set", target: "y", visible: false }, { op: "object.join", target: ["x", "y"] })
  assert.equal(k.doc.state.objects.get("x")!.visible, false)
})

test("al unir no aparece nada que no se viera, y se dice qué se ha quedado fuera", () => {
  const k = fresh(), ops = (...o: object[]): any => { const r = k.do({ ops: o } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }, get = (id: string) => k.doc.state.objects.get(id)!
  const box = (id: string) => worldBox(k.doc.state, get(id))
  // El molde de un reparto, el primero de la lista: el resultado lleva su nombre y lo que cuelga de él, pero no su forma
  let r = ops({ op: "mesh.box", name: "gota", size: 0.1, at: [5, 0, 0] }, { op: "object.empty", name: "colgado", parent: "gota" }, { op: "mesh.box", name: "g2", size: 0.1 }, { op: "mesh.box", name: "g3", size: 0.1, at: [1, 0, 0] }, { op: "object.set", target: "gota", visible: false }, { op: "object.join", target: ["gota", "g2", "g3"] })
  assert.deepEqual([get("gota").mesh!.nf, get("gota").visible, get("colgado").parent, get("g2"), get("g3")], [12, true, "gota", undefined, undefined])
  assert.ok(Math.abs(box("gota").max[0] - 1.05) < 1e-6, `llega a ${box("gota").max[0]}: ha salido el molde`)
  assert.match(r.warnings.join(" "), /"gota" estaba oculta: da su nombre/)
  // Una herramienta escondida, en medio: ni entra ni se pierde
  r = ops({ op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "corte", size: [0.2, 0.2, 9] }, { op: "object.set", target: "corte", visible: false }, { op: "mesh.box", name: "b", size: 1, at: [2, 0, 0] }, { op: "object.join", target: ["a", "corte", "b"], name: "pieza" })
  assert.deepEqual([get("pieza").mesh!.nf, get("corte").visible, get("corte").mesh!.nf], [12, false, 6])
  assert.match(r.warnings.join(" "), /"corte": estaba oculta y no entra/)
  // El primero cuelga de un grupo escondido: el resultado no puede quedarse con él
  r = ops({ op: "object.empty", name: "grupo" }, { op: "mesh.box", name: "c", size: 1, parent: "grupo" }, { op: "object.set", target: "grupo", visible: false }, { op: "mesh.box", name: "d", size: 1, at: [2, 0, 0] }, { op: "object.join", target: ["c", "d"] })
  assert.ok(isShown(k.doc.state, get("c")) && get("c").parent === null && get("c").mesh!.nf === 6)
  // Sin nada oculto, ni una palabra
  r = ops({ op: "mesh.box", name: "e", size: 1 }, { op: "mesh.box", name: "f", size: 1 }, { op: "object.join", target: ["e", "f"] })
  assert.ok(!/oculta/.test((r.warnings ?? []).join(" ")))
})
