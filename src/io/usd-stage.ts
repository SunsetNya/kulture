// La escena que sale de juntar las capas de un USD. Cada pieza es una pila de opiniones, de la que más manda a la que menos: lo suyo, lo que
// hereda, su variante, lo que referencia y lo que carga. Una propiedad vale lo que diga la primera que hable de ella.

import { type Arc, type Layer, type Prim, type Prop, type Samples, type Value } from "./usd-read.ts"

/** Una capa, de dónde salió (para lo que nombre ella) y cómo cuenta el tiempo. */
type Sheet = { readonly layer: Layer; readonly where: string; readonly offset: number; readonly scale: number }
/** Desde dónde se mira una pieza: qué capas, y a qué sitio de la escena ha ido a parar cada camino de ellas. */
type View = { readonly id: string; readonly sheets: readonly Sheet[]; readonly from: string; readonly to: string; readonly offset: number; readonly scale: number; readonly outer: View | null }
type Spec = { readonly prim: Prim; readonly sheet: Sheet; readonly view: View }
/** Lo que abre un archivo nombrado por otro. `null`: no está. */
export type Open = (asset: string, from: string) => { layer: Layer; where: string } | null
export type Read = { readonly type: string; readonly value: Value | undefined; readonly samples?: Samples; readonly meta: Record<string, any>; /** De qué archivo es. */ readonly where: string }

const MOST = 200_000, inside = (path: string, top: string): boolean => top === "/" || path === top || (path.startsWith(top) && /[/.]/.test(path[top.length]))

export class Node {
  readonly name: string
  readonly path: string
  readonly parent: Node | null
  readonly type: string
  /** Lo mismo escrito en los mismos sitios: dos piezas con la misma clave son copias. */
  readonly key: string
  private readonly specs: readonly Spec[]
  private readonly stage: Stage
  private under: Node[] | null = null
  constructor(stage: Stage, parent: Node | null, name: string, specs: readonly Spec[]) {
    this.stage = stage; this.parent = parent; this.name = name; this.specs = specs
    this.path = parent ? (parent.path === "/" ? `/${name}` : `${parent.path}/${name}`) : "/"
    this.type = specs.find((s) => s.prim.type)?.prim.type ?? ""
    this.key = specs.map((s) => stage.idOf(s.prim)).join()
  }
  get kids(): Node[] {
    if (this.under) return this.under
    const names = [...new Set(this.specs.flatMap((s) => [...s.prim.kids.keys()]))]
    return (this.under = names.flatMap((name) => { const n = this.stage.child(this, name, this.specs); return n ? [n] : [] }))
  }
  /** Un dato de la pieza misma, no de sus propiedades (`active`, `kind`…). */
  told(key: string): unknown { return this.specs.find((s) => s.prim.meta[key] !== undefined)?.prim.meta[key] }
  get names(): string[] { return [...new Set(this.specs.flatMap((s) => [...s.prim.props.keys()]))] }
  read(name: string): Read | null {
    let type = "", where = "", value: Value | undefined, samples: Samples | undefined, found = false
    const meta: Record<string, any> = {}
    for (const { prim, sheet, view } of this.specs) {
      const p = prim.props.get(name)
      if (!p) continue
      type ||= p.type
      for (const k in p.meta) meta[k] ??= p.meta[k]
      if (found || (p.value === undefined && !p.samples)) continue
      found = true; where = sheet.where; value = p.value
      const k = view.scale * sheet.scale, d = view.offset + view.scale * sheet.offset
      if (p.samples) samples = k === 1 && d === 0 ? p.samples : { times: Array.from(p.samples.times, (t) => t * k + d), values: p.samples.values }
    }
    // Tapado adrede es como no estar
    return type && (value !== null || samples) ? { type, value: value ?? undefined, ...(samples ? { samples } : {}), meta, where } : null
  }
  /** A lo que apunta una relación o de donde llega un valor, en los caminos de la escena entera. */
  to(name: string): string[] {
    const s = this.specs.find((x) => x.prim.props.get(name)?.to !== undefined)
    return s ? s.prim.props.get(name)!.to!.map((p) => placed(s.view, absolute(p, this.path, s.view))) : []
  }
}
/** `../Material`, desde la pieza que lo dice. */
function absolute(p: string, at: string, view: View): string {
  if (p.startsWith("/")) return p
  const base = (inside(at, view.to) ? (view.from === "/" ? "" : view.from) + at.slice(view.to === "/" ? 0 : view.to.length) : at).split("/")
  for (const step of p.split("/")) if (step === "..") base.pop(); else if (step !== ".") base.push(step)
  return base.join("/")
}
function placed(view: View, p: string): string {
  let at = p, v: View | null = view
  while (v) {
    if (!inside(at, v.from)) { if (v.outer && v.outer.id === v.id) { v = v.outer; continue } return at }
    const rest = v.from === "/" ? at : at.slice(v.from.length)
    return v.to === "/" ? rest || "/" : v.to + (rest === "/" ? "" : rest)
  }
  return at
}

export class Stage {
  readonly meta: Record<string, any>
  readonly notes = new Set<string>()
  readonly root: Node
  private readonly open: Open
  private readonly ids = new WeakMap<Prim, number>()
  private count = 0
  private made = 0
  private pulled = 0
  private readonly stacks = new Map<string, readonly Sheet[]>()
  private readonly known = new Map<string, Node | null>()
  constructor(layer: Layer, where: string, open: Open) {
    this.open = open
    this.meta = layer.meta
    const sheets = this.stack(layer, where), view: View = { id: where, sheets, from: "/", to: "/", offset: 0, scale: 1, outer: null }
    this.root = new Node(this, null, "", sheets.map((sheet) => ({ prim: sheet.layer.root, sheet, view })))
  }
  idOf(p: Prim): number { let i = this.ids.get(p); if (i === undefined) this.ids.set(p, (i = ++this.count)); return i }
  /** Una capa y las que tiene debajo, por orden. */
  private stack(layer: Layer, where: string): readonly Sheet[] {
    const known = this.stacks.get(where)
    if (known) return known
    const out: Sheet[] = [], seen = new Set<string>(), add = (l: Layer, w: string, offset: number, scale: number): void => {
      if (seen.has(w) || seen.size > 200) return
      seen.add(w)
      out.push({ layer: l, where: w, offset, scale })
      for (const a of l.under) { const next = this.get(a.asset, w); if (next) add(next.layer, next.where, offset + scale * a.offset, scale * a.scale) }
    }
    add(layer, where, 0, 1)
    this.stacks.set(where, out)
    return out
  }
  private get(asset: string, from: string): { layer: Layer; where: string } | null {
    const got = this.open(asset, from)
    if (!got) this.notes.add(`Falta «${asset.slice(0, 80)}», que este archivo nombra: lo que trae no se importa.`)
    return got
  }
  /** Lo que dicen de un camino las capas de una vista. */
  private site(view: View, path: string): Spec[] {
    const steps = path.split("/").filter(Boolean)
    return view.sheets.flatMap((sheet) => { let p: Prim | undefined = sheet.layer.root; for (const s of steps) p = p?.kids.get(s); return p ? [{ prim: p, sheet, view }] : [] })
  }
  /** Todas las opiniones sobre una pieza que está en `to`: las suyas y las que trae prestadas. */
  private gather(own: readonly Spec[], to: string, picks: ReadonlyMap<string, string>, trail: readonly string[]): Spec[] {
    const out: Spec[] = [...own], pull = (view: View, path: string, arc: Pick<Arc, "offset" | "scale">, sheet: Sheet, sheets = view.sheets, id = view.id): void => {
      const step = `${id}|${path}`, here = view.to === "/" ? to : (view.from === "/" ? "" : view.from) + to.slice(view.to.length)
      let round = trail.includes(step) || trail.length > 60 || (id === view.id && inside(here, path))
      // Tampoco lo que ya la está trayendo a ella
      for (let v: View | null = view; v && !round; v = v.outer) round = v.id === id && v.from === path
      if (round) return void this.notes.add("Hay piezas que se referencian a sí mismas: esa vuelta se ha cortado.")
      const next: View = { id, sheets, from: path, to, outer: view, offset: view.offset + view.scale * (sheet.offset + sheet.scale * arc.offset), scale: view.scale * sheet.scale * arc.scale }, found = this.site(next, path)
      if ((this.pulled += found.length) > MOST * 10) throw new Error("se referencia a sí mismo demasiadas veces")
      if (!found.length) this.notes.add(`Se nombra «${path}», que no está.`)
      for (const s of this.gather(found, to, picks, [...trail, step])) out.push(s)
    }, still = { offset: 0, scale: 1 }
    for (const { prim, view, sheet } of own) for (const p of prim.inherits) pull(view, absolute(p, to, view), still, { ...sheet, offset: 0, scale: 1 })
    for (const { prim, view, sheet } of own) for (const [set, options] of prim.sets) {
      const v = options.get(picks.get(set) ?? "")
      if (v) out.push(...this.gather([{ prim: v, view, sheet }], to, picks, trail))
    }
    for (const kind of ["refs", "loads"] as const) for (const { prim, view, sheet } of own) for (const a of prim[kind]) {
      if (!a.asset) { if (a.path) pull(view, a.path, a, sheet); continue }
      const got = this.get(a.asset, sheet.where)
      if (!got) continue
      const sheets = this.stack(got.layer, got.where), top = a.path || (got.layer.meta.defaultPrim ? `/${got.layer.meta.defaultPrim}` : [...got.layer.root.kids.keys()].map((k) => `/${k}`)[0])
      if (top) pull(view, top, a, sheet, sheets, got.where)
    }
    for (const { prim, view, sheet } of own) for (const p of prim.specializes) pull(view, absolute(p, to, view), still, { ...sheet, offset: 0, scale: 1 })
    return out
  }
  child(parent: Node, name: string, above: readonly Spec[]): Node | null {
    const path = parent.path === "/" ? `/${name}` : `${parent.path}/${name}`, own = above.flatMap((s) => { const prim = s.prim.kids.get(name); return prim ? [{ ...s, prim }] : [] })
    if (++this.made > MOST) throw new Error("tiene demasiadas piezas")
    // Qué variante: puede decirlo cualquiera de las capas, también una que solo aparece al elegir otra
    let picks = new Map<string, string>(), specs: Spec[] = []
    for (let turn = 0; turn < 6; turn++) {
      specs = this.gather(own, path, picks, [])
      const next = new Map<string, string>()
      for (const { prim } of specs) for (const [set, v] of Object.entries(prim.picks)) if (!next.has(set)) next.set(set, v)
      for (const { prim } of specs) for (const [set, options] of prim.sets) if (!next.get(set) && options.size) { const first = options.keys().next().value!; next.set(set, first); this.notes.add(`«${name}» trae variantes de «${set}» (${[...options.keys()].slice(0, 8).join(", ")}) y no dice cuál: va la primera, «${first}».`) }
      if (next.size === picks.size && [...next].every(([k, v]) => picks.get(k) === v)) break
      picks = next
    }
    // Lo que solo se matiza (`over`) o sirve de molde (`class`) no está en la escena
    if (!specs.some((s) => s.prim.how === "def") || specs[0].prim.how === "class" || specs.find((s) => s.prim.meta.active !== undefined)?.prim.meta.active === false) return null
    return new Node(this, parent, name, specs)
  }
  /** La pieza que hay en un camino. */
  at(path: string): Node | null {
    const known = this.known.get(path)
    if (known !== undefined) return known
    let n: Node | null = this.root
    for (const s of path.split("/").filter(Boolean)) n = n?.kids.find((k) => k.name === s) ?? null
    this.known.set(path, n)
    return n
  }
}
export type { Prop }
