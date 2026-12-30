// Bisel de aristas.
//
// Cada arista elegida se sustituye por una franja. Con `segments: 1` es un chaflán recto; con más, la franja
// sigue un arco de circunferencia. `width` es lo que retrocede cada cara desde la arista.
//
// Cómo funciona. En cada vértice tocado, cada esquina de cara recibe sus propios puntos:
//   - entre dos aristas biseladas, el punto que queda a `width` de las dos;
//   - entre una biselada y otra que no, un punto que resbala por la que no se bisela;
//   - entre dos sin biselar, los puntos que ya hayan resbalado por ellas (o el vértice de siempre).
// Con eso cada cara se reconstruye encogida, cada arista biselada deja una franja y en cada vértice queda un
// hueco que se rellena: con un casquete esférico donde se juntan tres o más biseles, o con una tapa.
//
// Una cara plana con agujeros llega partida en trozos (una cara no puede tener agujeros). Las costuras entre trozos no
// son geometría: al moverse el contorno pueden acabar cruzándolo, y entonces esa parte se vuelve a partir (planar.ts).

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { PolyMesh, MeshBuilder, foldedFace } from "./mesh.ts"
import { cleanLoops, collapse, dropSlivers } from "./cleanup.ts"
import { crossings, partition, isSound } from "./planar.ts"
import type { Chain, Nook } from "./fillet.ts"
import { carried } from "./soft.ts"
import { type Profile, type Shape, type Weights, profileShape } from "./profile.ts"
import { lazily } from "../core/lazy.ts"

const filletLater = lazily(import.meta.url)<typeof import("./fillet.ts")>("./fillet.ts")

export type BevelOpts = {
  width: number
  segments?: number
  tag?: string
  clamp?: boolean
  /** Cómo es el canto de lado a lado (profile.ts); por defecto, redondo. */
  profile?: Profile
  /** Con un perfil que no es igual por los dos lados, las caras por las que empieza. Por defecto, las que miran más hacia arriba. */
  first?: ArrayLike<number>
  /** Dónde se juntan tres cantos o más: redondeada, a inglete o cortada. */
  corner?: "round" | "miter" | "cut"
  /** Donde el canto dobla hacia dentro de una cara: en punta o en arco. */
  turn?: "sharp" | "round"
  /** La anchura de una arista en uno de sus vértices, si no es la de todas. */
  widthAt?: (edge: number, v: number) => number
  /** Ranura de material de las caras nuevas; sin ella, la de sus vecinas. */
  slot?: number
  /** Hasta cuántos grados se ven redondas las aristas del objeto. */
  smooth?: number
}
/** `width` es la anchura mayor que se llegó a usar y `minWidth` la menor (son distintas si hubo que estrechar en algún sitio). */
export type BevelResult = { mesh: PolyMesh; edges: number; skipped: number; width: number; minWidth: number; clamped: boolean; /** De qué cara sale cada una; -1, las nuevas. */ from?: Int32Array }

/** Un punto de una esquina: el vértice original, un punto que resbala por una arista, o uno nuevo desplazado. */
type Item = { v: number } | { q: number } | { d: Vec3 }

/** Esquina de una cara en un vértice tocado. */
type Corner = { k: number; v: number; p: number; x: number; f: number; uIn: Vec3; uOut: Vec3; bIn: boolean; bOut: boolean; items: Item[] }

/**
 * Sector: las caras seguidas de un vértice que están en el mismo plano (separadas solo por aristas planas sin
 * biselar, como las que deja una booleana al partir una cara). Para el bisel cuentan como una sola esquina.
 */
type Sector = {
  v: number
  /** Esquinas de sus caras, de la que tiene la arista de salida a la que tiene la de entrada. */
  corners: number[]
  pA: number
  xB: number
  perpIn: Vec3
  perpOut: Vec3
  uIn: Vec3
  uOut: Vec3
  bIn: boolean
  bOut: boolean
  detached: boolean
  normal: Vec3
  items: Item[]
}

const MIN_SIN = 0.05
const FLAT_COS = Math.cos(Math.PI / 180)

export function bevelEdges(m: PolyMesh, edgeKeys: Iterable<number>, opts: BevelOpts): BevelResult {
  const shape = profileShape(opts.profile, opts.segments ?? 1), n = shape.parts
  const tag = opts.tag ?? "bevel"
  const nv = m.nv
  const { FO, FV } = m
  const NRM = m.faceNormals()
  const edges = m.edges()
  const pos = (i: number): Vec3 => [m.P[i * 3], m.P[i * 3 + 1], m.P[i * 3 + 2]]
  const faceN = (f: number): Vec3 => [NRM[f * 3], NRM[f * 3 + 1], NRM[f * 3 + 2]]

  // Esquinas: una por cada vértice de cada cara (su número es su posición en FV)
  const nc = FV.length
  const cFace = new Int32Array(nc), cPrev = new Int32Array(nc), cNext = new Int32Array(nc)
  const out = new Map<number, number>() // arista dirigida v→x → esquina en v
  const valence = new Int32Array(nv)
  const broken = new Uint8Array(nv)
  for (let f = 0; f < m.nf; f++) {
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const kn = k + 1 < b ? k + 1 : a
      cFace[k] = f
      cNext[k] = kn
      cPrev[kn] = k
      const v = FV[k], x = FV[kn]
      valence[v]++
      const key = v * nv + x
      if (out.has(key)) {
        broken[v] = 1
        broken[x] = 1
      } else out.set(key, k)
    }
  }

  // Abanico de esquinas alrededor de un vértice, en orden. null si el vértice está en un borde o no es variedad.
  const fans = new Map<number, number[] | null>()
  const fanOf = (v: number, start: number): number[] | null => {
    const known = fans.get(v)
    if (known !== undefined) return known
    let fan: number[] | null = []
    if (broken[v]) fan = null
    else {
      let k = start
      for (;;) {
        fan.push(k)
        if (fan.length > valence[v]) {
          fan = null
          break
        }
        const next = out.get(v * nv + FV[cPrev[k]])
        if (next === undefined) {
          fan = null
          break
        }
        if (next === start) break
        k = next
      }
      if (fan && fan.length !== valence[v]) fan = null
    }
    fans.set(v, fan)
    return fan
  }

  // Aristas que de verdad se pueden biselar: con dos caras y con los dos extremos rodeados de caras
  const B = new Set<number>()
  let skipped = 0
  const seen = new Set<number>()
  for (const key of edgeKeys) {
    if (seen.has(key)) continue
    seen.add(key)
    const faces = edges.get(key)
    const [a, b] = m.edgeFromKey(key)
    const ka = out.get(a * nv + b), kb = out.get(b * nv + a)
    if (!faces || faces.length !== 2 || ka === undefined || kb === undefined || !fanOf(a, ka) || !fanOf(b, kb)) {
      skipped++
      continue
    }
    B.add(key)
  }
  const none: BevelResult = { mesh: m, edges: 0, skipped, width: 0, minWidth: 0, clamped: false }
  if (!B.size) return none
  const turns = opts.widthAt && inTurns(m, B, opts)
  if (turns) return { ...turns, skipped: skipped + turns.skipped }
  const isB = (a: number, b: number): boolean => B.has(m.edgeKey(a, b))
  const affected: number[] = []
  const isAffected = new Uint8Array(nv)
  for (const key of B)
    for (const v of m.edgeFromKey(key))
      if (!isAffected[v]) {
        isAffected[v] = 1
        affected.push(v)
      }

  /** La anchura de una arista en uno de sus vértices, en partes de la de todas. */
  const rate = (a: number, c: number): number => (opts.widthAt ? Math.max(0, opts.widthAt(m.edgeKey(a, c), a)) / opts.width : 1)

  // Geometría de cada sector y cuánto resbala cada arista sin biselar (por unidad de anchura)
  const corners = new Map<number, Corner>()
  const sectorsOf = new Map<number, Sector[]>()
  const slideAcc = new Map<number, number[]>()
  const addSlide = (key: number, s: number): void => {
    const l = slideAcc.get(key)
    if (l) l.push(s)
    else slideAcc.set(key, [s])
  }
  const isFlat = (a: number, c: number): boolean => {
    const key = m.edgeKey(a, c)
    if (B.has(key)) return false
    const fs = edges.get(key)!
    return fs.length === 2 && v3.dot(faceN(fs[0]), faceN(fs[1])) > FLAT_COS
  }
  for (const v of affected) {
    const fan = fans.get(v)!
    const P0 = pos(v)
    const nfan = fan.length
    for (const k of fan) {
      const p = FV[cPrev[k]], x = FV[cNext[k]]
      corners.set(k, { k, v, p, x, f: cFace[k], uIn: v3.norm(v3.sub(P0, pos(p))), uOut: v3.norm(v3.sub(pos(x), P0)), bIn: isB(p, v), bOut: isB(v, x), items: [] })
    }
    // flatIn[i]: la arista de entrada de la cara i (la que la separa de la cara i+1 del abanico) es plana
    const flatIn = fan.map((k) => isFlat(FV[cPrev[k]], v))
    let start = 0
    while (start < nfan && flatIn[(start + nfan - 1) % nfan]) start++
    if (start === nfan) {
      flatIn.fill(false)
      start = 0
    }
    const list: Sector[] = []
    let i = start, count = 0
    while (count < nfan) {
      const cs = [fan[i]]
      let j = i
      while (flatIn[j]) {
        j = (j + 1) % nfan
        cs.push(fan[j])
      }
      count += cs.length
      const last = corners.get(cs[0])!, first = corners.get(cs[cs.length - 1])!
      let normal: Vec3 = [0, 0, 0]
      for (const k of cs) normal = v3.add(normal, faceN(cFace[k]))
      const sec: Sector = {
        v,
        corners: cs,
        pA: first.p,
        xB: last.x,
        uIn: first.uIn,
        uOut: last.uOut,
        perpIn: v3.cross(faceN(first.f), first.uIn),
        perpOut: v3.cross(faceN(last.f), last.uOut),
        bIn: first.bIn,
        bOut: last.bOut,
        detached: false,
        normal: v3.norm(normal),
        items: [],
      }
      if (sec.bIn && !sec.bOut) {
        const sn = v3.dot(sec.perpIn, sec.uOut)
        if (sn > MIN_SIN) addSlide(v * nv + sec.xB, rate(v, sec.pA) / sn)
        else sec.detached = true
      } else if (!sec.bIn && sec.bOut) {
        const sn = -v3.dot(sec.perpOut, sec.uIn)
        if (sn > MIN_SIN) addSlide(v * nv + sec.pA, rate(v, sec.xB) / sn)
        else sec.detached = true
      }
      list.push(sec)
      i = (j + 1) % nfan
    }
    sectorsOf.set(v, list)
  }
  // Zonas planas: caras seguidas en el mismo plano. Al estrecharse, lo que no puede cruzarse son sus bordes (el contorno
  // y los agujeros). `rim` son las esquinas de las que sale un lado del borde
  type Zone = { faces: number[]; rim: number[]; planar: boolean; O: Vec3; X: Vec3; Y: Vec3 }
  const zones: Zone[] = [], zoned = new Uint8Array(m.nf)
  for (const c0 of corners.values()) {
    if (zoned[c0.f]) continue
    const faces = [c0.f], rim: number[] = []
    zoned[c0.f] = 1
    let N: Vec3 = [0, 0, 0]
    for (let i = 0; i < faces.length; i++) {
      N = v3.add(N, v3.scale(faceN(faces[i]), m.faceArea(faces[i])))
      for (let k = FO[faces[i]]; k < FO[faces[i] + 1]; k++) {
        if (!isFlat(FV[k], FV[cNext[k]])) rim.push(k)
        else for (const g of edges.get(m.edgeKey(FV[k], FV[cNext[k]]))!) if (!zoned[g]) {
          zoned[g] = 1
          faces.push(g)
        }
      }
    }
    N = v3.norm(N)
    const X = v3.norm(v3.cross(Math.abs(N[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], N)), O = pos(FV[FO[c0.f]])
    let size = 0, off = 0
    if (faces.length > 1) for (const f of faces) for (let k = FO[f]; k < FO[f + 1]; k++) {
      const d = v3.sub(pos(FV[k]), O)
      size = Math.max(size, v3.len(d))
      off = Math.max(off, Math.abs(v3.dot(d, N)))
    }
    // Una superficie curva muy fina también encadena caras casi planas: esa no es una zona plana
    zones.push({ faces, rim, planar: off <= size * 1e-4 && faces.every((g) => v3.dot(faceN(g), N) > 0.999), O, X, Y: v3.cross(N, X) })
  }
  const slide = new Map<number, number>()
  for (const [key, list] of slideAcc) slide.set(key, list.reduce((a, c) => a + c, 0) / list.length)

  // Final de un bisel suelto en un vértice con más aristas. Si las dos aristas vecinas se echan hacia atrás, la
  // franja llegaría más allá del vértice y montaría sobre las caras del otro lado. Entonces el corte se hace de
  // verdad: el plano del chaflán corta también las demás aristas y el vértice desaparece.
  for (const v of affected) {
    const secs = sectorsOf.get(v)!
    if (secs.length < 4) continue
    const ins = secs.filter((sec) => sec.bIn), outs = secs.filter((sec) => sec.bOut)
    if (ins.length !== 1 || outs.length !== 1 || ins[0] === outs[0]) continue
    const y1 = ins[0].xB, y3 = outs[0].pA
    const s1 = slide.get(v * nv + y1), s3 = slide.get(v * nv + y3)
    if (!s1 || !s3) continue
    const P0 = pos(v)
    const d0 = v3.norm(v3.sub(pos(ins[0].pA), P0))
    const a1 = v3.scale(v3.norm(v3.sub(pos(y1), P0)), s1), a3 = v3.scale(v3.norm(v3.sub(pos(y3), P0)), s3)
    if (v3.dot(a1, d0) + v3.dot(a3, d0) >= -1e-6) continue
    const nP = v3.norm(v3.cross(d0, v3.sub(a1, a3)))
    const h = v3.dot(a1, nP)
    const cuts = new Map<number, number>()
    let ok = Math.abs(h) > 1e-9
    for (const sec of secs) {
      for (const y of [sec.bIn ? -1 : sec.pA, sec.bOut ? -1 : sec.xB]) {
        if (!ok || y < 0 || y === y1 || y === y3 || cuts.has(y)) continue
        const t = h / v3.dot(v3.norm(v3.sub(pos(y), P0)), nP)
        if (t > 1e-9 && Number.isFinite(t)) cuts.set(y, t)
        else ok = false
      }
    }
    if (ok) for (const [y, t] of cuts) slide.set(v * nv + y, t)
  }
  /** ¿Dobla la cara hacia dentro en esta esquina? */
  const bends = (sec: Sector): boolean => sec.bIn && sec.bOut && v3.dot(v3.cross(sec.uIn, sec.uOut), sec.normal) < -0.1
  // Donde el canto rodea la esquina en arco: la única que dobla hacia dentro, y lo demás resbala por una sola arista
  const arcs = new Set<number>()
  if (opts.turn === "round") for (const [v, secs] of sectorsOf) if (secs.length === 3 && secs.filter(bends).length === 1) {
    const rest = secs.filter((sec) => !bends(sec))
    if (rest.every((sec) => !sec.detached && sec.bIn !== sec.bOut) && (slide.get(v * nv + (rest[0].bIn ? rest[0].xB : rest[0].pA)) ?? 0) > 0) arcs.add(v)
  }
  const qItem = (v: number, y: number): Item => ((slide.get(v * nv + y) ?? 0) > 0 ? { q: v * nv + y } : { v })

  for (const list of sectorsOf.values()) {
    for (const sec of list) {
      let L: Item[]
      if (sec.bIn && sec.bOut) {
        const c = v3.dot(sec.perpIn, sec.perpOut), den = Math.max(1 + c, 0.05), wIn = rate(sec.v, sec.pA), wOut = rate(sec.v, sec.xB)
        let d = v3.scale(v3.add(sec.perpIn, sec.perpOut), (wIn + wOut) / 2 / den)
        // Dos anchuras distintas: el punto que queda a la suya de cada una. Si siguen casi rectas, ese punto se va lejísimos: se pasa de una a otra
        if (wIn !== wOut && c < 1 - 1e-9) d = v3.add(d, v3.scale(v3.sub(sec.perpIn, sec.perpOut), ((wIn - wOut) / 2 / (1 - c)) * Math.min(1, 4 * Math.sqrt((1 - c) / 2))))
        L = [{ d }]
        if (arcs.has(sec.v) && bends(sec)) {
          const turn = Math.acos(Math.min(1, Math.max(-1, c))), steps = Math.max(2, Math.ceil(turn / (Math.PI / 2 / Math.max(2, n)) - 1e-9))
          L = Array.from({ length: steps + 1 }, (_, i): Item => { const t = i / steps, a = Math.sin((1 - t) * turn) / Math.sin(turn), b = Math.sin(t * turn) / Math.sin(turn); return { d: v3.scale(v3.add(v3.scale(sec.perpIn, a), v3.scale(sec.perpOut, b)), wIn + (wOut - wIn) * t) } })
        }
      } else if (sec.bIn) L = sec.detached ? [{ d: v3.scale(sec.perpIn, rate(sec.v, sec.pA)) }, qItem(sec.v, sec.xB)] : [qItem(sec.v, sec.xB)]
      else if (sec.bOut) L = sec.detached ? [qItem(sec.v, sec.pA), { d: v3.scale(sec.perpOut, rate(sec.v, sec.xB)) }] : [qItem(sec.v, sec.pA)]
      else {
        const a = qItem(sec.v, sec.pA), c = qItem(sec.v, sec.xB)
        L = "v" in a && "v" in c ? [a] : [a, c]
      }
      sec.items = L
      // Reparto entre las caras del sector: las aristas planas de dentro se enganchan a un solo punto
      const cs = sec.corners
      if (cs.length === 1) corners.get(cs[0])!.items = L
      else {
        let j = L.findIndex((it) => "v" in it)
        if (j < 0) j = 0
        corners.get(cs[cs.length - 1])!.items = L.slice(0, j + 1)
        for (let t = 1; t < cs.length - 1; t++) corners.get(cs[t])!.items = [L[j]]
        corners.get(cs[0])!.items = L.slice(j)
      }
    }
  }

  // Desplazamiento de un punto por unidad de anchura
  const disp = (it: Item): Vec3 => {
    if ("d" in it) return it.d
    if ("q" in it) {
      const v = Math.floor(it.q / nv), y = it.q % nv
      return v3.scale(v3.norm(v3.sub(pos(y), pos(v))), slide.get(it.q)!)
    }
    return [0, 0, 0]
  }

  // Anchura en cada vértice. A lo largo de una arista, lo que avanza un extremo más lo que avanza el otro no puede
  // pasar de su longitud: donde no cabe, se estrecha solo ahí (las franjas se afinan hacia las aristas cortas).
  const wOf = new Float64Array(nv)
  for (const v of affected) wOf[v] = opts.width
  let clamped = false

  /**
   * Cuánto puede avanzar un punto que sale del vértice de un sector en la dirección `dir` (dentro del plano de sus
   * caras) antes de salirse por una arista de verdad. Cruza las aristas planas como si no existieran.
   */
  const reach = (sec: Sector, dir: Vec3): number => {
    const O = pos(sec.v)
    let f = -1, skipA = -1, skipB = -1
    // Cara del sector en la que empieza: aquella cuya esquina contiene la dirección
    for (const k of sec.corners) {
      const c = corners.get(k)!
      const nrm = faceN(c.f)
      const e1 = v3.norm(v3.sub(dir, v3.scale(nrm, v3.dot(dir, nrm)))), e2 = v3.cross(nrm, e1)
      const ang = (q: Vec3): number => Math.atan2(v3.dot(q, e2), v3.dot(q, e1))
      const aX = ang(c.uOut), aP = ang(v3.neg(c.uIn))
      const TAU = Math.PI * 2
      const a = (((0 - aX) % TAU) + TAU) % TAU, bb = (((aP - aX) % TAU) + TAU) % TAU
      if (a > 1e-6 && a < bb - 1e-6) {
        f = c.f
        break
      }
    }
    if (f < 0) return Infinity
    let from = 0
    for (let guard = 0; guard < 64; guard++) {
      const nrm = faceN(f)
      const e1 = v3.norm(v3.sub(dir, v3.scale(nrm, v3.dot(dir, nrm)))), e2 = v3.cross(nrm, e1)
      // A mano: en una placa llena de agujeros, cada cara tiene cientos de lados y se mira desde cada uno de sus vértices
      const P = m.P, lo = FO[f], hi = FO[f + 1], [ox, oy, oz] = O, [ax, ay, az] = e2, [bx, by, bz] = e1
      let best = Infinity, ea = -1, eb = -1, a = FV[hi - 1], i0 = a * 3, ya = (P[i0] - ox) * ax + (P[i0 + 1] - oy) * ay + (P[i0 + 2] - oz) * az
      for (let k = lo; k < hi; k++) {
        const c = FV[k], i1 = c * 3, yc = (P[i1] - ox) * ax + (P[i1 + 1] - oy) * ay + (P[i1 + 2] - oz) * az
        if (!((ya > 0 && yc > 0) || (ya < 0 && yc < 0) || ya === yc) && a !== sec.v && c !== sec.v && !((a === skipA && c === skipB) || (a === skipB && c === skipA))) {
          const xa = (P[i0] - ox) * bx + (P[i0 + 1] - oy) * by + (P[i0 + 2] - oz) * bz, xc = (P[i1] - ox) * bx + (P[i1 + 1] - oy) * by + (P[i1 + 2] - oz) * bz, x = xa + ((xc - xa) * -ya) / (yc - ya)
          if (x > from + 1e-12 && x < best) {
            best = x
            ea = a
            eb = c
          }
        }
        a = c
        i0 = i1
        ya = yc
      }
      if (ea < 0) return Infinity
      if (!isFlat(ea, eb)) return best
      const fs = edges.get(m.edgeKey(ea, eb))!
      f = fs[0] === f ? fs[1] : fs[0]
      skipA = ea
      skipB = eb
      from = best
    }
    return Infinity
  }

  /**
   * La anchura no puede cambiar de golpe entre dos vértices vecinos: si uno ha tenido que estrecharse, sus vecinos
   * se estrechan poco a poco hacia él (como mucho, la mitad de lo que mide la arista que los une). Sin esto, las
   * franjas de aristas contiguas se cruzarían.
   */
  const links: [number, number, number][] = []
  for (const c of corners.values()) if (c.v < c.x && isAffected[c.x]) links.push([c.v, c.x, 0.5 * v3.dist(pos(c.v), pos(c.x))])
  const taper = (): void => {
    for (let pass = 0; pass < 200; pass++) {
      let changed = false
      for (const [u, v, slack] of links) {
        if (wOf[u] > wOf[v] + slack + 1e-15) {
          wOf[u] = wOf[v] + slack
          changed = true
        } else if (wOf[v] > wOf[u] + slack + 1e-15) {
          wOf[v] = wOf[u] + slack
          changed = true
        }
      }
      if (!changed) break
      clamped = true
    }
  }

  /**
   * Sitio entre bordes que no se tocan: un agujero crece hacia el contorno y el contorno hacia el agujero, y entre los
   * dos no pueden comerse lo que los separa. Se mira cada punta contra cada lado de su zona, en su plano.
   */
  const clearance = (): void => {
    const allowed = new Map<number, number>()
    const cap = (v: number, k: number): void => {
      if (wOf[v] > 0) allowed.set(v, Math.min(allowed.get(v) ?? Infinity, wOf[v] * k))
    }
    for (const z of zones) {
      const n = z.rim.length
      if (!z.planar || n <= 4) continue
      const S = new Float64Array(n * 8), va = new Int32Array(n), vb = new Int32Array(n), loop = new Map<number, number>()
      const root = (v: number): number => {
        let r = v
        while (loop.get(r) !== r) r = loop.get(r)!
        while (loop.get(v) !== r) {
          const up = loop.get(v)!
          loop.set(v, r)
          v = up
        }
        return r
      }
      let far = 0
      const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]
      z.rim.forEach((k, i) => {
        const kn = cNext[k], a = (va[i] = FV[k]), x = (vb[i] = FV[kn]), ca = corners.get(k), cb = corners.get(kn)
        const pa = v3.sub(pos(a), z.O), pb = v3.sub(pos(x), z.O), da = ca ? disp(ca.items[ca.items.length - 1]) : ([0, 0, 0] as Vec3), db = cb ? disp(cb.items[0]) : ([0, 0, 0] as Vec3)
        ;[pa, pb, da, db].forEach((p, j) => {
          S[i * 8 + j * 2] = v3.dot(p, z.X)
          S[i * 8 + j * 2 + 1] = v3.dot(p, z.Y)
        })
        far = Math.max(far, v3.len(da) * wOf[a], v3.len(db) * wOf[x])
        for (const v of [a, x]) if (!loop.has(v)) loop.set(v, v)
        loop.set(root(a), root(x))
        for (let c = 0; c < 2; c++) {
          lo[c] = Math.min(lo[c], S[i * 8 + c], S[i * 8 + 2 + c])
          hi[c] = Math.max(hi[c], S[i * 8 + c], S[i * 8 + 2 + c])
        }
      })
      if (!(far > 0)) continue
      // Una cara convexa puede consumirse hasta un punto. En las demás queda siempre una tira: un cuello sin anchura o un
      // agujero tocando el contorno no son una cara válida
      let convex = new Set(z.rim.map((_, i) => root(va[i]))).size === 1 && z.faces.length === 1
      for (let i = 0; convex && i < n; i++) {
        const o = i * 8, q = ((i + 1) % n) * 8
        if ((S[o + 2] - S[o]) * (S[q + 3] - S[q + 1]) - (S[o + 3] - S[o + 1]) * (S[q + 2] - S[q]) < 0) convex = false
      }
      // Los lados, repartidos en franjas a lo largo de la zona: solo se comparan los que pueden llegar a tocarse
      const ax = hi[0] - lo[0] >= hi[1] - lo[1] ? 0 : 1, reachR = far * 2, bands = Math.max(1, Math.min(1024, Math.floor((hi[ax] - lo[ax]) / reachR))), step = (hi[ax] - lo[ax]) / bands || 1
      const band = (x: number): number => Math.max(0, Math.min(bands - 1, Math.floor((x - lo[ax]) / step)))
      const near: number[][] = Array.from({ length: bands }, () => [])
      for (let i = 0; i < n; i++) {
        const p = S[i * 8 + ax], q = S[i * 8 + 2 + ax]
        for (let c = band(Math.min(p, q) - reachR); c <= band(Math.max(p, q) + reachR); c++) near[c].push(i)
      }
      for (let e = 0; e < n * 2; e++) {
        const i = e >> 1, o = i * 8 + (e & 1) * 2, v = e & 1 ? vb[i] : va[i], px = S[o], py = S[o + 1], dx = S[o + 4], dy = S[o + 5]
        for (const j of near[band(S[o + ax])]) {
          const a = va[j], x = vb[j], q = j * 8
          if (a === v || x === v) continue
          const ex = S[q + 2] - S[q], ey = S[q + 3] - S[q + 1], l2 = ex * ex + ey * ey
          let t = l2 > 0 ? ((px - S[q]) * ex + (py - S[q + 1]) * ey) / l2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          let ux = S[q] + ex * t - px, uy = S[q + 1] + ey * t - py
          const d = hypot2(ux, uy)
          if (d > reachR || d < 1e-12) continue
          ux /= d
          uy /= d
          const need = wOf[v] * (dx * ux + dy * uy) - (1 - t) * wOf[a] * (S[q + 4] * ux + S[q + 5] * uy) - t * wOf[x] * (S[q + 6] * ux + S[q + 7] * uy)
          const room = convex ? d : d * 0.95
          if (need <= room * (1 + 1e-9)) continue
          cap(v, room / need)
          cap(a, room / need)
          cap(x, room / need)
        }
      }
    }
    for (const [v, w] of allowed) if (w < wOf[v]) {
      wOf[v] = w
      clamped = true
    }
  }

  if (opts.clamp ?? true) {
    // Una cara estrecha no admite un bisel más ancho que la mitad de lo que mide en la dirección en que se encoge
    for (const list of sectorsOf.values()) {
      for (const sec of list) {
        for (const it of sec.items) {
          if (!("d" in it)) continue
          const len = v3.len(it.d)
          if (len < 1e-9) continue
          const cap = (0.5 * reach(sec, it.d)) / len
          if (cap < wOf[sec.v]) {
            wOf[sec.v] = cap
            clamped = true
          }
        }
      }
    }
    taper()
    // Cada extremo se queda con su parte proporcional de la arista; así el resultado no depende del orden
    const allowed = new Float64Array(nv).fill(Infinity)
    // `a` y `bb`: lo que avanza cada extremo a lo largo de la arista; `pu` y `pv`: lo que se aparta de ella hacia
    // dentro de la cara. Si los dos extremos se apartan distinto, la arista gira: ese giro también ocupa sitio.
    const limit = (u: number, a: number, pu: number, v: number, bb: number, pv: number, L: number): void => {
      const need = a * wOf[u] + (v >= 0 ? bb * wOf[v] : 0) + Math.abs(pu * wOf[u] - (v >= 0 ? pv * wOf[v] : 0))
      if (need <= L * (1 + 1e-12) || need < 1e-12) return
      allowed[u] = Math.min(allowed[u], (wOf[u] * L) / need)
      if (v >= 0) allowed[v] = Math.min(allowed[v], (wOf[v] * L) / need)
    }
    for (const c of corners.values()) {
      const L = v3.dist(pos(c.v), pos(c.x))
      const side = v3.cross(faceN(c.f), c.uOut)
      const dLast = disp(c.items[c.items.length - 1])
      const c2 = corners.get(cNext[c.k])
      const dFirst = c2 ? disp(c2.items[0]) : null
      limit(c.v, Math.max(0, v3.dot(dLast, c.uOut)), v3.dot(dLast, side), c2 ? c.x : -1, dFirst ? Math.max(0, -v3.dot(dFirst, c.uOut)) : 0, dFirst ? v3.dot(dFirst, side) : 0, L)
      if (!corners.has(cPrev[c.k])) {
        const d0 = disp(c.items[0])
        limit(c.v, Math.max(0, -v3.dot(d0, c.uIn)), v3.dot(d0, v3.cross(faceN(c.f), c.uIn)), -1, 0, 0, v3.dist(pos(c.v), pos(c.p)))
      }
    }
    for (const v of affected) {
      if (allowed[v] < wOf[v]) {
        wOf[v] = allowed[v]
        clamped = true
      }
    }
    clearance()
    taper()
  }

  // Vértices nuevos. Si aun así dos bordes de una misma zona se cruzan, se estrecha ahí y se vuelve a empezar
  let b = new MeshBuilder()
  const bp = (i: number): Vec3 => [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]]
  const flat2 = (z: Zone, i: number): [number, number] => {
    const p = v3.sub(bp(i), z.O)
    return [v3.dot(p, z.X), v3.dot(p, z.Y)]
  }
  const seqs = new Map<number, number[]>()
  const place = (): number[] => {
    b = new MeshBuilder()
    b.appendVertices(m)
    seqs.clear()
    const owner: number[] = [], index = new Map<Item | number, number>()
    for (const c of corners.values()) {
      const P0 = pos(c.v)
      seqs.set(
        c.k,
        c.items.map((it) => {
          if ("v" in it) return it.v
          const key = "q" in it ? it.q : it
          let i = index.get(key)
          if (i === undefined) {
            i = b.vertex(v3.add(P0, v3.scale(disp(it), wOf[c.v])))
            index.set(key, i)
            owner[i] = c.v
          }
          return i
        }),
      )
    }
    return owner
  }
  /** Vértices de los que salen lados del borde de una zona que se cruzan entre sí. */
  const tangled = (owner: number[]): Set<number> => {
    const out = new Set<number>()
    for (const z of zones) {
      if (!z.planar) continue
      if (z.rim.length <= 4 && z.faces.length === 1) {
        // Un triángulo del revés o un cuadro cruzado: dos de sus esquinas giran al contrario
        const p = z.rim.flatMap((k) => seqs.get(k) ?? [FV[k]]), at = p.map(bp), N = v3.cross(z.X, z.Y), n = p.length
        let turned = 0
        for (let i = 0; i < n; i++) if (v3.dot(v3.cross(v3.sub(at[(i + 1) % n], at[i]), v3.sub(at[(i + 2) % n], at[(i + 1) % n])), N) < -1e-9 * v3.dist(at[i], at[(i + 1) % n]) * v3.dist(at[(i + 1) % n], at[(i + 2) % n])) turned++
        if (n <= 4 && turned > 1) for (const i of p) if (owner[i] !== undefined) out.add(owner[i])
        if (n <= 4) continue
      }
      const sides: [number, number][] = [], rim = new Set(z.rim)
      for (const f of z.faces) for (let k = FO[f]; k < FO[f + 1]; k++) {
        const seq = seqs.get(k)
        if (seq) for (let i = 1; i < seq.length; i++) sides.push([seq[i - 1], seq[i]])
        if (rim.has(k)) sides.push([seq ? seq[seq.length - 1] : FV[k], seqs.get(cNext[k])?.[0] ?? FV[cNext[k]]])
      }
      const at = new Map<number, [number, number]>()
      for (const s of sides) for (const i of s) if (!at.has(i)) at.set(i, flat2(z, i))
      for (const [i, j] of crossings(sides, (p) => at.get(p)!)) for (const p of [...sides[i], ...sides[j]]) if (owner[p] !== undefined) out.add(owner[p])
    }
    return out
  }
  for (let round = 0; ; round++) {
    const owner = place()
    if (!(opts.clamp ?? true) || round === 24) break
    const bad = tangled(owner)
    if (!bad.size) break
    for (const v of bad) wOf[v] *= 0.8
    clamped = true
    taper()
  }
  let wMax = 0, wMin = Infinity
  for (const v of affected) {
    wMax = Math.max(wMax, wOf[v])
    wMin = Math.min(wMin, wOf[v])
  }
  if (clamped && (opts.clamp ?? true)) {
    const curved = curves(m, B, wOf, opts, shape, skipped)
    if (curved) return curved
  }
  if (!(wMax > 1e-9)) return none

  // Clases de vértice
  const patchV = new Uint8Array(nv) // todas sus aristas biseladas (3 o más): casquete
  const inlineOther = new Map<number, number>() // un solo bisel que acaba en un vértice de tres aristas: el arco entra en la cara
  for (const v of affected) {
    const secs = sectorsOf.get(v)!
    if (secs.length >= 3 && secs.every((sec) => sec.bIn && sec.bOut)) patchV[v] = 1
    else if (secs.length === 3 && n > 1) {
      const ends = secs.filter((sec) => sec.bIn)
      const flat = secs.filter((sec) => !sec.bIn && !sec.bOut)
      if (ends.length === 1 && flat.length === 1 && flat[0].items.length === 2 && flat[0].items.every((it) => "q" in it) && secs.every((sec) => !sec.detached))
        inlineOther.set(v, ends[0].pA)
    }
  }

  // Perfiles: los puntos de un extremo de franja, compartidos por todo lo que pase por ellos
  const profiles = new Map<string, number[]>()
  const profile = (iA: number, iD: number, K: Vec3, beta: number, mark: string, first = true): number[] => {
    if (n === 1) return [iA, iD]
    if (iA === iD) return new Array(n + 1).fill(iA)
    const lo = Math.min(iA, iD), hi = Math.max(iA, iD)
    const key = `${lo}:${hi}:${mark}`
    let list = profiles.get(key)
    if (!list) {
      const A = bp(lo), D = bp(hi)
      list = [lo]
      // `turned`: la lista empieza por la segunda cara
      const w = shape.at(beta), turned = !shape.even && (lo === iA) !== first
      for (let j = 0; j < w.length; j++) {
        const [x, wk, y] = turned ? w[w.length - 1 - j] : w[j], wa = turned ? y : x, wd = turned ? x : y
        list.push(b.vertex([wa * A[0] + wk * K[0] + wd * D[0], wa * A[1] + wk * K[1] + wd * D[1], wa * A[2] + wk * K[2] + wd * D[2]]))
      }
      list.push(hi)
      profiles.set(key, list)
    }
    return list[0] === iA ? list : [...list].reverse()
  }
  const betaOf = (key: number): number => {
    const [f, g] = edges.get(key)!
    return Math.acos(Math.min(1, Math.max(-1, v3.dot(faceN(f), faceN(g)))))
  }
  const lead = shape.even ? null : leading(m, B, opts.first)
  /** Los extremos a inglete, por vértice y arista. */
  const mitered = new Map<string, number[]>()
  /** Extremo en `v` de la franja de la arista (v, other), desde el punto `iFrom`, que está en la cara `f`, hasta `iTo`. */
  const endProfile = (v: number, other: number, iFrom: number, iTo: number, f: number): number[] => {
    const key = m.edgeKey(v, other), cut = mitered.get(`${v}:${key}`)
    if (cut) return cut[0] === iFrom ? cut : [...cut].reverse()
    let K = pos(v)
    let mark = `v${v}`
    if (patchV[v]) {
      const dir = v3.norm(v3.sub(pos(other), K))
      // Nunca más allá del vértice: en el rincón de una letra, la franja se pasaría al lado de la otra
      const t = Math.max(0, v3.dot(v3.sub(bp(iFrom), K), dir) + v3.dot(v3.sub(bp(iTo), K), dir)) / 2
      K = v3.add(K, v3.scale(dir, t))
      mark = `e${key}`
    }
    return profile(iFrom, iTo, K, betaOf(key), mark, !lead || lead.get(key) === f)
  }

  // A inglete, los puntos de cada franja siguen por su arista hasta encontrarse con los de la franja de al lado, y las líneas del perfil llegan hasta el centro
  if (opts.corner === "miter" && shape.even) for (const v of affected) if (patchV[v]) {
    // Un chaflán recto llega al centro por su línea de en medio
    const n2 = Math.max(2, n), secs = sectorsOf.get(v)!, k = secs.length, at = secs.map((sec) => seqs.get(sec.corners[0])![0]), dir = secs.map((sec) => v3.norm(v3.sub(pos(sec.pA), pos(v)))), w = secs.map((sec) => (n > 1 ? shape.at(betaOf(m.edgeKey(v, sec.pA))) : [[0.5, 0, 0.5]]))
    // Franja i: de la cara i a la i + 1. Su punto j, contando desde una u otra, en el plano que pasa por sus dos extremos
    const spot = (i: number, j: number): Vec3 => {
      const A = bp(at[i]), D = bp(at[(i + 1) % k]), t = (v3.dot(v3.sub(A, pos(v)), dir[i]) + v3.dot(v3.sub(D, pos(v)), dir[i])) / 2, K = v3.add(pos(v), v3.scale(dir[i], t)), [a, c, d] = w[i][j - 1]
      return [0, 1, 2].map((x) => a * A[x] + c * K[x] + d * D[x]) as Vec3
    }
    /** El punto más cercano a unas rectas. */
    const meet = (lines: [Vec3, Vec3][]): Vec3 => {
      const A = new Float64Array(9), r: Vec3 = [0, 0, 0]
      for (const [p, d] of lines) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const e = +(i === j) - d[i] * d[j]; A[i * 3 + j] += e; r[i] += e * p[j] }
      const x: Vec3 = [A[0], A[3], A[6]], y: Vec3 = [A[1], A[4], A[7]], z: Vec3 = [A[2], A[5], A[8]], det = v3.dot(x, v3.cross(y, z))
      return Math.abs(det) < 1e-12 ? lines[0][0] : [v3.dot(r, v3.cross(y, z)) / det, v3.dot(x, v3.cross(r, z)) / det, v3.dot(x, v3.cross(y, r)) / det]
    }
    const mid = Math.floor(n2 / 2), stem = secs.map((_, i) => [at[i], ...Array.from({ length: n2 % 2 ? mid : mid - 1 }, (_, j) => { const h = (i + k - 1) % k; return b.vertex(meet([[spot(i, j + 1), dir[i]], [spot(h, n2 - j - 1), dir[h]]])) })])
    const center = n2 % 2 ? [] : [b.vertex(meet(secs.map((_, i) => [spot(i, mid), dir[i]])))]
    secs.forEach((sec, i) => mitered.set(`${v}:${m.edgeKey(v, sec.pA)}`, [...stem[i], ...center, ...stem[(i + 1) % k].toReversed()]))
  }

  // Caras originales, encogidas
  const polys: number[][] = []
  for (let f = 0; f < m.nf; f++) {
    const verts: number[] = []
    for (let k = FO[f]; k < FO[f + 1]; k++) {
      const seq = seqs.get(k)
      if (!seq) {
        verts.push(FV[k])
        continue
      }
      const c = corners.get(k)!
      const other = inlineOther.get(c.v)
      if (other !== undefined && !c.bIn && !c.bOut && seq.length === 2) verts.push(...endProfile(c.v, other, seq[0], seq[1], edges.get(m.edgeKey(c.p, c.v))!.find((g) => g !== c.f)!))
      else verts.push(...seq)
    }
    polys.push(verts)
  }
  // Trozos de una zona plana que han salido del revés o cruzados: se vuelve a partir lo que ocupan, y si no basta, con sus vecinos
  const remade = new Map<number, number[][]>()
  for (const z of zones) {
    if (!z.planar || z.faces.length < 2) continue
    const at = (i: number): [number, number] => flat2(z, i)
    const sick = new Set(z.faces.filter((f) => !isSound(polys[f], at)))
    while (sick.size) {
      const first: number = sick.values().next().value!, group = new Set([first])
      const kin = (f: number): boolean => m.FR[f] === m.FR[first] && m.FM[f] === m.FM[first] && !remade.has(f)
      for (const f of sick) if (kin(f)) group.add(f)
      for (;;) {
        const made = partition([...group].map((f) => polys[f]), at)
        if (made) {
          for (const f of group) remade.set(f, [])
          remade.set(first, made)
          break
        }
        const before = group.size
        for (const f of [...group]) for (let k = FO[f]; k < FO[f + 1]; k++) if (isFlat(FV[k], FV[cNext[k]])) for (const g of edges.get(m.edgeKey(FV[k], FV[cNext[k]]))!) if (kin(g)) group.add(g)
        if (group.size === before) break
      }
      for (const f of group) sick.delete(f)
    }
  }
  mendCurved()
  /**
   * Lo mismo en lo curvo: las facetas de una superficie redonda que son más estrechas que el canto se vuelven del revés al encogerse. Cada una se junta con sus
   * vecinas, las que siguen la superficie, y ese trozo se vuelve a partir mirándolo de frente.
   */
  function mendCurved(): void {
    const facing = (n: Vec3): ((i: number) => [number, number]) => { const X = v3.norm(v3.cross(Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], n)), Y = v3.cross(n, X); return (i) => { const p = bp(i); return [v3.dot(p, X), v3.dot(p, Y)] } }
    const sick = new Set<number>()
    for (const f of new Set([...corners.values()].map((c) => c.f))) if (!remade.has(f) && !isSound(polys[f], facing(faceN(f)))) sick.add(f)
    while (sick.size) {
      const first: number = sick.values().next().value!, group = new Set([first])
      // Hasta tres vueltas de vecinas: más allá ya no es un trozo que se vea entero de frente
      for (let ring = 0; ring < 4; ring++) {
        const n = v3.norm([...group].reduce((s, f) => v3.add(s, v3.scale(faceN(f), m.faceArea(f))), [0, 0, 0] as Vec3)), made = partition([...group].map((f) => polys[f]), facing(n))
        if (made && [...group].every((f) => v3.dot(faceN(f), n) > 0.5)) {
          for (const f of group) remade.set(f, [])
          remade.set(first, made)
          break
        }
        for (const f of [...group]) for (let k = FO[f]; k < FO[f + 1]; k++) if (!isB(FV[k], FV[cNext[k]])) for (const g of edges.get(m.edgeKey(FV[k], FV[cNext[k]]))!) if (m.FR[g] === m.FR[first] && m.FM[g] === m.FM[first] && !remade.has(g) && v3.dot(faceN(f), faceN(g)) > 0.7) group.add(g)
      }
      for (const f of group) sick.delete(f)
    }
  }
  const source: number[] = []
  for (let f = 0; f < m.nf; f++) for (const poly of remade.get(f) ?? [polys[f]]) if (b.face(poly, m.regionOf(f), m.FM[f]) >= 0) source.push(f)

  // Entre dos materiales, el canto es siempre del que más superficie tiene: decidido arista a arista saldría a trozos
  const share = new Map<number, number>()
  if (m.FM.some((s) => s !== m.FM[0])) for (let f = 0; f < m.nf; f++) share.set(m.FM[f], (share.get(m.FM[f]) ?? 0) + m.faceArea(f))
  const paint = (faces: number[]): number => {
    if (opts.slot !== undefined) return opts.slot
    let best = m.FM[faces[0]]
    if (share.size) for (const f of faces) {
      const s = m.FM[f], d = share.get(s)! - share.get(best)!
      if (d > 0 || (d === 0 && s < best)) best = s
    }
    return best
  }

  // Franjas
  for (const key of B) {
    const [u, v] = m.edgeFromKey(key)
    const kfu = out.get(u * nv + v)!, kfv = cNext[kfu]
    const kgv = out.get(v * nv + u)!, kgu = cNext[kgv]
    const su = seqs.get(kfu)!, sv = seqs.get(kgv)!
    const A = su[su.length - 1], Bf = seqs.get(kfv)![0], C = sv[sv.length - 1], D = seqs.get(kgu)![0]
    const U = [...endProfile(u, v, D, A, cFace[kgv])].reverse()
    const V = endProfile(v, u, Bf, C, cFace[kfu])
    const mat = paint([cFace[kfu], cFace[kgv]])
    if (n === 1) b.face([...V.toReversed(), ...U], tag, mat)
    else for (let j = 0; j < n; j++) b.face([V[j], U[j], U[j + 1], V[j + 1]], tag, mat)
  }

  // Huecos de los vértices
  const half = Math.floor(n / 2), same = new Map<number, number>()
  for (const v of affected) {
    if (inlineOther.has(v)) continue
    const fan = fans.get(v)!
    const mat = paint(fan.map((k) => cFace[k]))
    if (patchV[v]) {
      const sides: number[][] = []
      const normals: Vec3[] = []
      const secs = sectorsOf.get(v)!
      const corner = (sec: Sector): number => seqs.get(sec.corners[0])![0]
      for (let i = 0; i < secs.length; i++) {
        sides.push(endProfile(v, secs[i].pA, corner(secs[i]), corner(secs[(i + 1) % secs.length]), cFace[secs[i].corners[secs[i].corners.length - 1]]))
        normals.push(secs[i].normal)
      }
      // A inglete solo queda hueco si los tramos son impares: el polígono de en medio
      if (mitered.size) (n > 1 && n % 2 && b.face(sides.map((l) => l[half]), tag, mat))
      else {
        const keys = secs.map((sec) => m.edgeKey(v, sec.pA)), firsts = secs.map((sec, i) => !lead || lead.get(keys[i]) === cFace[sec.corners[sec.corners.length - 1]])
        fillCorner(b, { sides, normals, dirs: secs.map((sec) => v3.norm(v3.sub(pos(sec.pA), pos(v)))), at: pos(v) }, { shape, corner: opts.corner, tag, mat, firsts, size: 1e-7 * wOf[v], same })
      }
      continue
    }
    if (arcs.has(v)) {
      // En abanico: del arco de la cara que dobla al punto por el que resbalan las otras dos
      const secs = sectorsOf.get(v)!, sec = secs.find(bends)!, list = [...sec.corners].reverse().flatMap((k) => seqs.get(k)!).filter((q, i, l) => q !== l[i - 1]), f = cFace[sec.corners[0]], other = secs.find((x) => x.bIn && x !== sec)!, q = seqs.get(other.corners[0])!.at(-1)!
      const ribs = list.map((from, i) => { const t = i / (list.length - 1), edge = m.edgeKey(v, t < 0.5 ? sec.pA : sec.xB); return i && i < list.length - 1 ? profile(from, q, pos(v), betaOf(m.edgeKey(v, sec.pA)) * (1 - t) + betaOf(m.edgeKey(v, sec.xB)) * t, `v${v}`, !lead || edges.get(edge)!.some((g) => g === lead.get(edge) && sec.corners.some((k) => cFace[k] === g))) : endProfile(v, i ? sec.xB : sec.pA, from, q, i ? cFace[sec.corners[0]] : cFace[sec.corners[sec.corners.length - 1]] ?? f) })
      for (let i = 0; i + 1 < ribs.length; i++) for (let j = 0; j < n; j++) b.face([ribs[i][j], ribs[i][j + 1], ribs[i + 1][j + 1], ribs[i + 1][j]], tag, mat)
      continue
    }
    const poly: number[] = []
    for (let i = 0; i < fan.length; i++) {
      const c = corners.get(fan[i])!, seq = seqs.get(fan[i])!
      for (let j = seq.length - 1; j >= 0; j--) poly.push(seq[j])
      if (c.bIn) {
        const sn = seqs.get(fan[(i + 1) % fan.length])!
        const arc = endProfile(v, c.p, seq[0], sn[sn.length - 1], c.f)
        for (let j = 1; j < arc.length - 1; j++) poly.push(arc[j])
      }
    }
    for (const loop of cleanLoops(poly)) fillLoop(b, loop, tag, mat)
  }

  const touched = new Set<number>()
  for (const c of corners.values()) touched.add(c.f)
  // Donde el bisel ocupa justo lo que hay, quedan franjas y caras sin anchura: se cierran sobre sí mismas. Una milésima del canto ya no es anchura
  if (same.size) b.FV = b.FV.map((v) => { while (same.has(v)) v = same.get(v)!; return v })
  const built = b.build(), box = built.bbox(), shut = collapse(built, Math.max(1e-9, v3.dist(box.min, box.max) * 1e-7, wMax * 1e-3)), first = shut?.mesh ?? built
  // Donde el canto se ha tenido que afinar casi hasta nada, sus dos orillas pueden cambiarse de lado: esas caras se cierran por ahí
  const bent: number[] = [], speck = 1e-4 * wMax * wMax
  for (let f = 0; f < first.nf; f++) { const g = shut ? shut.faces[f] : f, s = source[g]; if ((s === undefined || touched.has(s)) && (first.faceArea(f) < speck || (first.faceSize(f) > 3 && foldedFace(first, f)))) bent.push(f) }
  const again = bent.length ? collapse(first, wMax * 0.05, 0, bent) : null, slim = dropSlivers(again?.mesh ?? first)
  const was = (f: number): number => { let g = slim.from ? slim.from[f] : f; if (again) g = again.faces[g]; return shut ? shut.faces[g] : g }
  const from = Int32Array.from({ length: slim.mesh.nf }, (_, f) => source[was(f)] ?? -1)
  return { mesh: carried(slim.mesh, m, (f) => from[f]), edges: B.size, skipped, width: wMax, minWidth: wMin, clamped, from }
}

/**
 * Donde se juntan cantos de anchos muy distintos no hay una esquina que valga para todos: se hace como en un taller, primero el ancho y después el estrecho,
 * que rodea la esquina ya redondeada. Se compara lo redondo que es cada uno, que no es lo que retrocede: un canto muy abierto retrocede poco. null si no
 * pasa en ningún sitio, o si los anchos son varios y se encuentran ellos.
 */
function inTurns(m: PolyMesh, B: ReadonlySet<number>, opts: BevelOpts): BevelResult | null {
  const at = new Map<number, number[]>(), wide = new Set<number>(), narrow = new Set<number>(), w = (k: number, v: number): number => opts.widthAt!(k, v), near = 1.3, N = m.faceNormals()
  const round = (k: number, v: number): number => { const [f, g] = m.edges().get(k)!; return w(k, v) / Math.max(0.02, Math.tan(Math.acos(Math.min(1, Math.max(-1, N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]))) / 2)) }
  for (const k of B) for (const v of m.edgeFromKey(k)) { const l = at.get(v); if (l) l.push(k); else at.set(v, [k]) }
  const mixed = [...at].filter(([v, l]) => { const r = l.map((k) => round(k, v)).sort((a, b) => b - a); return l.length > 2 && r[0] > near * r[1] })
  for (const [v, l] of mixed) { const most = Math.max(...l.map((k) => round(k, v))); for (const k of l) (round(k, v) === most ? wide : narrow).add(k) }
  for (const k of narrow) wide.delete(k)
  if (!wide.size) return null
  const first = bevelEdges(m, wide, opts)
  if (!first.edges || !first.from) return null
  // Lo que queda, en la malla nueva: la misma pareja de caras, y el arco por el que la cara de en medio rodea ahora cada esquina
  const pairs = new Map<string, number>(), arcs = new Map<number, { v: number; k: number }[]>(), edges = m.edges(), of = first.from, name = (f: number, g: number): string => (f < g ? `${f},${g}` : `${g},${f}`)
  for (const k of B) if (!wide.has(k)) pairs.set(name(...(edges.get(k) as [number, number])), k)
  for (const [v, l] of mixed) for (const k of l) if (!wide.has(k)) for (const f of edges.get(k)!) if (l.some((x) => x !== k && !wide.has(x) && edges.get(x)!.includes(f))) arcs.set(f, [...(arcs.get(f) ?? []), { v, k }])
  const own = new Map<number, number>(), far = 3 * opts.width
  for (const [k, faces] of first.mesh.edges()) {
    if (faces.length !== 2) continue
    const f = of[faces[0]], g = of[faces[1]], same = f >= 0 && g >= 0 ? pairs.get(name(f, g)) : undefined
    if (same !== undefined) { own.set(k, same); continue }
    if (f < 0 === g < 0) continue
    const [a, b] = first.mesh.edgeFromKey(k), mid = v3.lerp(first.mesh.vert(a), first.mesh.vert(b), 0.5), hit = arcs.get(Math.max(f, g))?.find((x) => v3.dist(m.vert(x.v), mid) < far)
    if (hit) own.set(k, hit.k)
  }
  const like = (k: number, v: number): number => { const [a, b] = m.edgeFromKey(own.get(k)!), p = first.mesh.vert(v); return w(own.get(k)!, v3.dist(m.vert(a), p) < v3.dist(m.vert(b), p) ? a : b) }
  const last = bevelEdges(first.mesh, own.keys(), { ...opts, widthAt: like, ...(opts.first ? { first: of.map((f) => (f < 0 ? 0 : opts.first![f])) } : {}) })
  if (!last.edges) return first
  return { mesh: last.mesh, edges: B.size, skipped: 0, width: Math.max(first.width, last.width), minWidth: Math.min(first.minWidth, last.minWidth), clamped: first.clamped || last.clamped, ...(last.from ? { from: last.from.map((f) => (f < 0 ? -1 : of[f])) } : {}) }
}

/**
 * Las cadenas de aristas que se han tenido que estrechar porque van a saltos entre las facetas de dos superficies curvas, redondeadas como curvas
 * (fillet.ts), y después lo demás. null si no hay ninguna que mejore así.
 */
function curves(m: PolyMesh, B: ReadonlySet<number>, wOf: Float64Array, opts: BevelOpts, shape: Shape, skipped: number): BevelResult | null {
  const tight = (l: readonly Chain[]): number => l.reduce((s, c) => c.verts.reduce((s, v) => Math.min(s, wOf[v]), s), Infinity) / opts.width
  // Las cadenas sueltas, y las que se juntan en esquinas, todas a la vez: así cada una sabe por dónde llegan las demás
  const jobs = [...filletLater().chainsOf(m, B).map((c) => [c]), ...(opts.widthAt || opts.corner === "miter" ? [] : filletLater().netsOf(m, B))].map((l) => ({ l, least: tight(l) })).filter((x) => x.least < 0.9)
  if (!jobs.length) return null
  /** Lo que miden de media tal como han quedado. Un grupo entero no se estrecha porque no quepa en un rincón suyo: solo si saldría a dientes. */
  const typical = (l: readonly Chain[]): number => { let long = 0, sum = 0; for (const { verts } of l) for (let i = 0; i + 1 < verts.length; i++) { const d = v3.dist(m.vert(verts[i]), m.vert(verts[i + 1])); long += d; sum += ((wOf[verts[i]] + wOf[verts[i + 1]]) / 2 / opts.width) * d } return sum / (long || 1) }
  const lead = shape.even ? null : leading(m, B, opts.first)
  let mesh = m, now = Int32Array.from({ length: m.nv }, (_, v) => v), fresh = new Uint8Array(m.nf), from = Int32Array.from({ length: m.nf }, (_, f) => f), least = Infinity, done = 0
  const rest = new Set(B)
  for (const { l, least: before } of jobs) {
    const old = Int32Array.from(now), back = new Int32Array(mesh.nv).fill(-1)
    old.forEach((v, i) => { if (v >= 0) back[v] = i })
    const here = l.map((c) => ({ ...c, verts: c.verts.map((v) => old[v]) }))
    if (here.some((c) => c.verts.some((v) => v < 0))) continue
    const key = (k: number): number => { const [a, b] = mesh.edgeFromKey(k); return m.edgeKey(back[a], back[b]) }, stop = new Set<number>(), same = new Map<number, number>()
    for (const k of rest) { const [a, b] = m.edgeFromKey(k); if (old[a] >= 0 && old[b] >= 0) stop.add(mesh.edgeKey(old[a], old[b])) }
    const leftFirst = (c: Chain): boolean => { if (!lead) return true; const [a, b] = c.verts.map((v) => back[v]), k0 = m.edgeKey(a, b); return lead.get(k0) === m.edges().get(k0)!.find((f) => { const vs = m.face(f); return vs[(vs.indexOf(a) + 1) % vs.length] === b }) }
    const r = filletLater().fillet(mesh, here, {
      width: opts.width, widthAt: opts.widthAt && ((k, v) => opts.widthAt!(key(k), back[v])), shape, tag: opts.tag ?? "bevel", slot: opts.slot ?? -1, stop, fresh, leftFirst, smooth: opts.smooth,
      nook: (b, x) => { const at = b.nf; fillCorner(b, x, { shape, corner: opts.corner, tag: opts.tag ?? "bevel", mat: opts.slot ?? b.FM[Math.max(0, at - 1)], firsts: x.sides.map(() => true), size: 1e-7 * opts.width, same }) },
    })
    if (!r || same.size || r.scale < before * 1.15 || (l.length > 1 && before > 0.15 && r.scale < 0.9 * typical(l))) continue
    for (const { verts, closed } of l) for (let i = 0; i < verts.length - (closed ? 0 : 1); i++) { rest.delete(m.edgeKey(verts[i], verts[(i + 1) % verts.length])); done++ }
    least = Math.min(least, r.scale)
    now = new Int32Array(m.nv).fill(-1)
    r.verts.forEach((v, i) => { if (v >= 0 && back[v] >= 0) now[back[v]] = i })
    fresh = Uint8Array.from(r.from, (f) => (f < 0 ? 1 : fresh[f]))
    from = r.from.map((f) => (f < 0 ? -1 : from[f]))
    mesh = r.mesh
  }
  if (!done) return null
  const keys: number[] = [], own = new Map<number, number>()
  for (const k of rest) { const [a, b] = m.edgeFromKey(k); if (now[a] >= 0 && now[b] >= 0) { const q = mesh.edgeKey(now[a], now[b]); keys.push(q); own.set(q, k) } }
  const back = new Int32Array(mesh.nv).fill(-1)
  now.forEach((v, i) => { if (v >= 0) back[v] = i })
  const last = bevelEdges(mesh, keys, { ...opts, ...(opts.widthAt ? { widthAt: (k: number, v: number) => opts.widthAt!(own.get(k)!, back[v]) } : {}), ...(opts.first ? { first: from.map((f) => (f < 0 ? 0 : opts.first![f])) } : {}) })
  return { mesh: last.mesh, edges: last.edges + done, skipped: skipped + last.skipped, width: Math.max(last.width, opts.width * least), minWidth: Math.min(last.edges ? last.minWidth : Infinity, opts.width * least), clamped: last.clamped || least < 1, from: last.from ? last.from.map((f) => (f < 0 ? -1 : from[f])) : from }
}

/**
 * Con un perfil que no es igual por los dos lados, por qué cara empieza en cada arista. A lo largo de una cadena de aristas es siempre el mismo lado: el que
 * tenga más de las caras `first` o, sin ellas, el que mire más hacia arriba (a igualdad, hacia el frente, y después hacia la derecha).
 */
function leading(m: PolyMesh, B: ReadonlySet<number>, first?: ArrayLike<number>): Map<number, number> {
  const at = new Map<number, number[]>(), edges = m.edges(), N = m.faceNormals(), out = new Map<number, number>()
  for (const key of B) for (const v of m.edgeFromKey(key)) at.set(v, [...(at.get(v) ?? []), key])
  /** La cara que recorre la arista de `a` a `c`, y la otra. */
  const sides = (key: number, a: number): [number, number] => {
    const [f, g] = edges.get(key)!, [u, v] = m.edgeFromKey(key), c = a === u ? v : u, vs = m.face(f)
    return vs[(vs.indexOf(a) + 1) % vs.length] === c ? [f, g] : [g, f]
  }
  const score = (f: number): number => (first ? +!!first[f] : N[f * 3 + 2] + 1e-3 * -N[f * 3 + 1] + 1e-6 * N[f * 3])
  for (const seed of B) {
    if (out.has(seed)) continue
    // La cadena entera, hacia un lado y hacia el otro, mientras no se bifurque
    const [u, v] = m.edgeFromKey(seed), chain: [number, number][] = []
    out.set(seed, -1)
    for (const [from, to, back] of [[u, v, false], [v, u, true]] as const) {
      let key = seed, a: number = from, c: number = to
      if (!back) chain.push([key, a])
      for (;;) {
        const near = at.get(c)!
        if (near.length !== 2) break
        key = near[0] === key ? near[1] : near[0]
        if (out.has(key)) break
        out.set(key, -1)
        const [x, y] = m.edgeFromKey(key), far = x === c ? y : x
        a = c
        c = far
        chain.push([key, back ? c : a])
      }
    }
    let lean = 0
    for (const [key, a] of chain) { const [f, g] = sides(key, a), [x, y] = m.edgeFromKey(key); lean += (score(f) - score(g)) * v3.dist(m.vert(x), m.vert(y)) }
    for (const [key, a] of chain) out.set(key, sides(key, a)[lean >= 0 ? 0 : 1])
  }
  return out
}

/** Tapa un contorno: una sola cara si es plano (o pequeño), un abanico alrededor de su centro si no. */
function fillLoop(b: MeshBuilder, loop: number[], region: string, mat: number): void {
  const pts = loop.map((i): Vec3 => [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]])
  if (loop.length <= 4) {
    b.face(loop, region, mat)
    return
  }
  let c: Vec3 = [0, 0, 0]
  for (const p of pts) c = v3.add(c, p)
  c = v3.scale(c, 1 / pts.length)
  let nrm: Vec3 = [0, 0, 0]
  let size = 0
  for (let i = 0; i < pts.length; i++) {
    nrm = v3.add(nrm, v3.cross(v3.sub(pts[i], c), v3.sub(pts[(i + 1) % pts.length], c)))
    size = Math.max(size, v3.dist(pts[i], c))
  }
  const nh = v3.norm(nrm)
  let dev = 0
  for (const p of pts) dev = Math.max(dev, Math.abs(v3.dot(v3.sub(p, c), nh)))
  if (dev <= size * 1e-6 + 1e-12) {
    b.face(loop, region, mat)
    return
  }
  const ci = b.vertex(c)
  for (let i = 0; i < loop.length; i++) b.face([loop[i], loop[(i + 1) % loop.length], ci], region, mat)
}

/** Cierra una esquina en la que se juntan varias franjas. `firsts`: si cada una empieza por la primera de sus dos caras; `same`: donde se apuntan los puntos que son uno. */
function fillCorner(b: MeshBuilder, { sides, normals, dirs }: Nook, { shape, corner, tag, mat, firsts, size, same }: { shape: Shape; corner?: BevelOpts["corner"]; tag: string; mat: number; firsts: readonly boolean[]; size: number; same: Map<number, number> }): void {
  const n = shape.parts, k = sides.length, at = (i: number): Vec3 => [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]], pair = (x: number, y: number): void => { if (x !== y) same.set(Math.max(x, y), Math.min(x, y)) }
  if (corner === "cut") {
    // Cada franja acaba en su propio corte, y entre ellos queda una cara plana. En un chaflán recto esos cortes son sus lados; si el perfil cruza de un
    // lado a otro de esa recta (una S, unos escalones), se tapa todo de una vez, en abanico
    const sway = shape.at(Math.PI / 2).map((w) => w[1])
    if (!sway.every((x) => x > 1e-9) && !sway.every((x) => x < -1e-9)) fillLoop(b, sides.flatMap((l) => l.slice(0, -1)), tag, mat)
    else { for (const l of sides) if (n > 1) fillLoop(b, l, tag, mat); fillLoop(b, sides.map((l) => l[0]), tag, mat) }
    return
  }
  // Si un canto dobla hacia un lado y los otros dos hacia el otro (el rincón de una letra), una esfera no vale: se va de una franja a la otra en arcos
  const out = dirs.map((d, i) => v3.dot(v3.cross(normals[i], normals[(i + 1) % k]), d) < 0), odd = k === 3 && n > 1 ? out.findIndex((x, i) => x !== out[(i + 1) % 3] && x !== out[(i + 2) % 3]) : -1
  if (odd >= 0) {
    fillNook(b, sides[odd], sides[(odd + 2) % 3], sides[(odd + 1) % 3].toReversed(), dirs[(odd + 2) % 3], dirs[(odd + 1) % 3], (beta) => (firsts[odd] ? shape.at(beta) : shape.at(beta).map(([x, y, z]) => [z, y, x] as const).toReversed()), tag, mat)
    return
  }
  // Un perfil que entra a escuadra: las franjas de al lado empiezan por la misma línea, y ahí no hay hueco que tapar
  let s = 0
  while (shape.bulge === undefined && 2 * (s + 1) <= n && sides.every((l, i) => v3.dist(at(l[n - s - 1]), at(sides[(i + 1) % k][s + 1])) <= size)) s++
  for (let j = 1; j <= s; j++) sides.forEach((l, i) => pair(l[n - j], sides[(i + 1) % k][j]))
  if (n - 2 * s > 0) fillPatch(b, s ? sides.map((l) => l.slice(s, n - s + 1)) : sides, normals, n - 2 * s, tag, mat, shape.bulge)
  else if (!(n % 2)) for (const l of sides) pair(l[n / 2], sides[0][n / 2])
}

/**
 * El rincón donde dos cantos que doblan hacia fuera se encuentran con uno que dobla hacia dentro. `base`: el final de la franja de este; `left` y `right`: los de
 * las otras dos, desde el punto que comparten hasta las dos puntas de `base`; `a` y `c`: por dónde van sus aristas. Cada fila sale de una franja siguiéndola y
 * entra en la otra, con la misma curva que `base`: queda tangente a las tres y nunca pasa al otro lado.
 */
function fillNook(b: MeshBuilder, base: number[], left: number[], right: number[], a: Vec3, c: Vec3, weights: (beta: number) => Weights, region: string, mat: number): void {
  const n = left.length - 1, at = (i: number): Vec3 => [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]], ac = v3.dot(a, c), den = 1 - ac * ac, rows: number[][] = []
  for (let j = 1; j < n; j++) {
    // Donde se encuentran las dos líneas, siguiendo cada una su franja: el punto a medio camino, si no llegan a tocarse
    const p = at(left[j]), q = at(right[j]), d = v3.sub(q, p), s = den > 1e-9 ? (v3.dot(d, a) - ac * v3.dot(d, c)) / den : 0, t = den > 1e-9 ? (ac * v3.dot(d, a) - v3.dot(d, c)) / den : 0, K = den > 1e-9 ? v3.lerp(v3.add(p, v3.scale(a, s)), v3.add(q, v3.scale(c, t)), 0.5) : v3.lerp(p, q, 0.5)
    const u = v3.norm(v3.sub(K, p)), w = v3.norm(v3.sub(q, K)), beta = Math.acos(Math.min(1, Math.max(-1, v3.dot(u, w))))
    rows.push([left[j], ...weights(beta).map(([x, k, y]) => b.vertex(v3.add(v3.add(v3.scale(p, x), v3.scale(K, k)), v3.scale(q, y)))), right[j]])
  }
  rows.push(base)
  for (let i = 0; i + 1 < base.length; i++) {
    b.face([rows[0][i], rows[0][i + 1], left[0]], region, mat)
    for (let j = 0; j + 1 < rows.length; j++) b.face([rows[j + 1][i], rows[j + 1][i + 1], rows[j][i + 1], rows[j][i]], region, mat)
  }
}

/**
 * Casquete donde se juntan k biseles. `sides[i]` va de la esquina i a la i+1 con n tramos. Se rellena por anillos
 * de quads hacia el centro. Cada punto interior mezcla las esquinas y se hincha siguiendo la mezcla de sus normales:
 * en una esquina de caja sale un octavo de esfera exacto. `bulge`: cuánto se hincha (1, eso). Sin él, el perfil es un dibujo cualquiera y cada punto
 * mezcla los de los dos lados que tiene cerca.
 */
function fillPatch(b: MeshBuilder, sides: number[][], normals: Vec3[], n: number, region: string, mat: number, bulge?: number): void {
  const k = sides.length
  const M = sides.map((s): Vec3 => [b.P[s[0] * 3], b.P[s[0] * 3 + 1], b.P[s[0] * 3 + 2]])
  const radius: number[] = []
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k
    const dn = v3.sub(normals[j], normals[i]), l2 = v3.dot(dn, dn)
    radius.push(l2 > 1e-8 ? v3.dot(v3.sub(M[j], M[i]), dn) / l2 : 0)
  }
  /** Punto del sector de la esquina i: `a` pasos hacia la esquina siguiente y `c` pasos hacia la anterior. */
  const onSide = (i: number, a: number): Vec3 => { const v = sides[(i + k) % k][a] * 3; return [b.P[v], b.P[v + 1], b.P[v + 2]] }
  const at = (i: number, a: number, c: number): Vec3 => {
    const p = a / n, q = c / n
    // Lo que se aparta cada lado de su recta, llevado hacia dentro y menguando
    if (bulge === undefined) {
      const near = onSide(i, a), far = onSide(i - 1, n - c), A = onSide(i, 0), B = onSide(i, n), C = onSide(i - 1, 0), own = (x: Vec3, from: Vec3, to: Vec3, t: number): Vec3 => v3.sub(x, v3.lerp(from, to, t))
      let flat: Vec3 = v3.add(v3.scale(A, (1 - p) * (1 - q)), v3.add(v3.scale(B, p * (1 - q)), v3.scale(C, (1 - p) * q)))
      for (let j = 0; j < k; j++) flat = v3.add(flat, v3.scale(M[j], (p * q) / k))
      return v3.add(flat, v3.add(v3.scale(own(near, A, B, p), 1 - q), v3.scale(own(far, A, C, q), 1 - p)))
    }
    const lam = new Array<number>(k).fill(0)
    lam[i] += (1 - p) * (1 - q)
    lam[(i + 1) % k] += p * (1 - q)
    lam[(i + k - 1) % k] += (1 - p) * q
    if (k === 4) lam[(i + 2) % k] += p * q
    else for (let j = 0; j < k; j++) lam[j] += (p * q) / k
    let base: Vec3 = [0, 0, 0], nn: Vec3 = [0, 0, 0]
    let num = 0, den = 0
    for (let j = 0; j < k; j++) {
      base = v3.add(base, v3.scale(M[j], lam[j]))
      nn = v3.add(nn, v3.scale(normals[j], lam[j]))
      const wj = lam[j] * lam[(j + 1) % k]
      num += wj * radius[j]
      den += wj
    }
    const l = v3.len(nn)
    if (l < 1e-9 || den < 1e-12) return base
    return v3.add(base, v3.scale(v3.sub(v3.scale(nn, 1 / l), nn), (bulge * num) / den))
  }
  // Con cantos muy distintos la esfera se sale por encima de alguna cara: de ahí no se pasa
  const walls = M.flatMap((p, i) => { const h = M.map((q) => v3.dot(v3.sub(q, p), normals[i])), size = Math.max(...h.map(Math.abs)); return size < 1e-12 ? [] : h.every((x) => x <= 1e-9 * size) ? [{ p, n: normals[i] }] : h.every((x) => x >= -1e-9 * size) ? [{ p, n: v3.neg(normals[i]) }] : [] })
  const put = (p: Vec3): number => { for (const w of walls) { const over = v3.dot(v3.sub(p, w.p), w.n); if (over > 0) p = v3.sub(p, v3.scale(w.n, over)) } return b.vertex(p) }
  let outer = sides
  let mm = n, depth = 0
  while (mm >= 2) {
    const mi = mm - 2, jj = depth + 1
    const inner: number[][] = []
    if (mi === 0) {
      let c: Vec3 = [0, 0, 0]
      for (let i = 0; i < k; i++) c = v3.add(c, v3.scale(at(i, n / 2, n / 2), 1 / k))
      const mid = put(c)
      for (let i = 0; i < k; i++) inner.push([mid])
    } else {
      for (let i = 0; i < k; i++) {
        const side: number[] = []
        for (let s = 0; s < mi; s++) {
          const a = jj + s
          side.push(put(a <= n / 2 ? at(i, a, jj) : at((i + 1) % k, jj, n - jj - s)))
        }
        inner.push(side)
      }
      for (let i = 0; i < k; i++) inner[i].push(inner[(i + 1) % k][0])
    }
    for (let i = 0; i < k; i++) {
      const O = outer[i], I = inner[i], On = outer[(i + 1) % k]
      for (let s = 1; s <= mm - 2; s++) b.face([O[s], O[s + 1], I[s], I[s - 1]], region, mat)
      b.face([O[mm - 1], O[mm], On[1], I[mi]], region, mat)
    }
    outer = inner
    mm = mi
    depth = jj
  }
  if (mm === 1) b.face(outer.map((s) => s[0]), region, mat)
}
