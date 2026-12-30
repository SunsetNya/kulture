// Comprueba, al abrir un proyecto, lo que manda sobre otra cosa: cuentas, reglas, temblores, mandos de una curva y marcas. Lo demás del movimiento lo mira
// files.ts. Un archivo estropeado se dice al abrirlo, y no a mitad de un vídeo.

import { formulaOf } from "../core/formula.ts"
import { isPace } from "../core/pace.ts"
import { RULES } from "../core/rules.ts"
import type { Mark } from "../core/scene.ts"

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v), nums = (v: unknown, n?: number): boolean => Array.isArray(v) && (n === undefined || v.length === n) && v.every(num)
const opt = (v: unknown, ok: (v: unknown) => boolean): boolean => v === undefined || ok(v)
const text = (v: unknown): boolean => typeof v === "string"
const sum = (v: unknown): boolean => { try { return typeof v === "string" && !!formulaOf(v) } catch { return false } }
/** Un número, o una cuenta que lo da. */
const count = (v: unknown): boolean => num(v) || sum(v)
const vec = (v: unknown): boolean => nums(v, 3)
const spot = (v: any): boolean => (Array.isArray(v) ? vec(v) : text(v?.on) && vec(v.at) && opt(v.bone, text))
const range = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every((r) => Array.isArray(r) && r.length === 2 && r.every((x) => x === null || num(x)))
const fields = (o: unknown, ok: (v: unknown, k: string) => boolean): boolean => !!o && typeof o === "object" && !Array.isArray(o) && Object.entries(o).every(([k, v]) => ok(v, k))

function ruleFits(r: any): boolean {
  if (!r || !text(r.name) || !RULES.includes(r.type) || !opt(r.influence, count) || ![r.start, r.end, r.fade].every((v) => opt(v, num)) || !opt(r.bone, text)) return false
  switch (r.type) {
    case "copy": return Array.isArray(r.of) && r.of.length > 0 && r.of.every((x: any) => x && spot(x.spot) && num(x.weight) && opt(x.rel, (m) => nums(m, 16))) && Array.isArray(r.what) && r.what.every((w: unknown) => ["position", "rotation", "scale"].includes(w as string)) && opt(r.axes, (a) => nums(a)) && opt(r.offset, vec) && opt(r.lag, count)
    case "distance": return spot(r.to) && opt(r.min, count) && opt(r.max, count)
    case "limit": return [r.position, r.rotation, r.scale].every((v) => opt(v, range))
    case "plane": return spot(r.at) && vec(r.normal) && opt(r.gap, count)
    case "aim": return spot(r.at) && vec(r.front) && opt(r.about, vec) && opt(r.lag, count)
    case "stretch": return spot(r.to) && opt(r.from, spot) && vec(r.near) && vec(r.far) && num(r.volume)
    case "path": return text(r.along) && opt(r.at, count) && vec(r.front) && opt(r.offset, vec) && opt(r.chain, num)
    default: return text(r.on) && opt(r.gap, count) && opt(r.turn, vec) && opt(r.way, vec)
  }
}
const arm = (a: unknown): boolean => a === undefined || a === null || fields(a, (v, k) => (k === "in" || k === "out") && nums(v))

/** ¿Está entero lo que un movimiento lleva de más? */
export function restFits(m: any): boolean {
  return opt(m.drives, (d) => fields(d, (x: any) => x && sum(x.text) && opt(x.within, (w) => Array.isArray(w) && w.length === 2 && w.every((v) => v === null || num(v))))) && opt(m.rules, (l) => Array.isArray(l) && l.every(ruleFits)) &&
    (m.moves ?? []).every((x: any) => isPace(x?.ease) && opt(x.whole, (l) => Array.isArray(l) && l.every(text)) && opt(x.was, (o) => fields(o, () => true)) && opt(x.shake, (s: any) => s && fields(s.by, (v) => num(v) || nums(v)) && num(s.rate) && s.rate > 0 && num(s.rough) && num(s.seed) && nums(s.fade, 2))) &&
    Object.values(m.clips ?? {}).every((c: any) => opt(c?.lap, (v) => v === "offset" || v === "mirror") && Object.values(c?.tracks ?? {}).every((k: any) => (Array.isArray(k?.ease) ? k.ease.every(isPace) : isPace(k?.ease)) && opt(k.arms, (l) => Array.isArray(l) && l.length === k.t.length && l.every(arm))))
}
/** Las marcas de un archivo que se entienden. */
export const momentsFrom = (v: unknown): readonly Mark[] | undefined => {
  const list = Array.isArray(v) ? v.filter((m): m is Mark => m && text(m.name) && num(m.time) && m.time >= 0 && opt(m.camera, text) && opt(m.mix, num) && opt(m.note, text)) : []
  return list.length ? list : undefined
}
