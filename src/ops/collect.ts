// object.collect: colecciones. Otra manera de ordenar la escena, que no cambia de qué cuelga cada cosa.

import { type Tx, defineOp } from "../core/ops.ts"
import { S, normalizeColor } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Collections, collectionsOf, isIn } from "../core/collections.ts"
import { idRanges } from "../core/families.ts"

const EXAMPLE = { name: "muebles", add: ["mesa", "silla.*"] }

defineOp({
  name: "object.collect",
  label: "Ordenar en colecciones",
  summary: 'Pone objetos en una colección con nombre (un objeto puede estar en varias), la enciende o la apaga. En cualquier orden que pida objetos se elige con "#nombre": target: "#muebles"; "#muebles & #madera", los que están en las dos; "#muebles | #madera", los de una u otra; "#muebles & !#viejo", quitando otra. Lo apagado no se ve ni se exporta; `solo` deja solo esa. No cambia de qué cuelga cada cosa: para eso, object.parent. «muebles/salon» está dentro de «muebles». ask { what: "collections" } las lista.',
  params: {
    name: S.str("La colección: «muebles», «muebles/salon»."),
    add: S.refs("Lo que entra. Con un grupo va lo que lleva dentro.", { optional: true }),
    remove: S.refs("Lo que sale (los objetos siguen donde estaban).", { optional: true }),
    visible: S.bool("Encenderla o apagarla.", { optional: true }),
    solo: S.bool("true: se ve solo esta (y otras con solo). false: deja de ser así.", { optional: true }),
    render: S.bool("false: se ve al trabajar, pero no sale en los renders ni en los vídeos (guías, referencias, piezas de recambio).", { optional: true }),
    color: S.color("Un color para reconocerla en las listas.", { optional: true }),
    rename: S.str("Nombre nuevo.", { optional: true }),
    merge: S.bool("Con `rename`: si ya hay una con ese nombre, las junta.", { default: false }),
    delete: S.bool("La deshace. Los objetos no se borran.", { default: false }),
  },
  examples: [EXAMPLE, { name: "borrador", add: "prueba.*", visible: false }, { name: "muebles", solo: true }, { name: "guias", add: "guia.*", render: false }],
  run(tx: Tx, p) {
    const name = clean(p.name, "name"), made: Record<string, { off?: true; unshot?: true; color?: string }> = { ...tx.scene.collections }, had = collectionsOf(tx.state), known = name in made || had.has(name) || [...had.keys()].some((k) => k.startsWith(`${name}/`))
    if (!known && p.add === undefined) throw new KultureError("not_found", `No hay ninguna colección "${name}".`, { path: "name", hint: `${had.size ? `Hay: ${[...had.keys()].slice(0, 40).join(", ")}.${suggest(name, [...had.keys()])} ` : ""}Con \`add\` se hace nueva.`, example: { ...EXAMPLE, name } })
    const inside = (tag: string): boolean => tag === name || tag.startsWith(`${name}/`), put = (next: Record<string, { off?: true; unshot?: true; color?: string }>, only = tx.scene.only): void => { const { only: _was, ...rest } = tx.scene; tx.scene = { ...rest, collections: next as Collections, ...(only?.length ? { only } : {}) }; tx.sceneTouched = true }
    if (p.delete) {
      let n = 0
      for (const o of [...tx.objects.values()]) if (o.tags.some(inside)) { tx.update(o.id, { tags: o.tags.filter((t) => !inside(t)) }); n++ }
      for (const k of Object.keys(made)) if (inside(k)) delete made[k]
      put(made, tx.scene.only?.filter((k) => !inside(k)))
      return { deleted: name, objects: n }
    }
    for (const id of (p.add ?? []) as string[]) { const o = tx.obj(id); if (!o.tags.includes(name)) tx.update(o.id, { tags: [...o.tags, name] }) }
    for (const id of (p.remove ?? []) as string[]) { const o = tx.obj(id); if (!o.tags.some(inside)) throw new KultureError("no_effect", `"${o.id}" no está en "${name}".`, { path: "remove", hint: o.tags.length ? `Está en: ${o.tags.join(", ")}.` : "No está en ninguna." }); tx.update(o.id, { tags: o.tags.filter((t) => !inside(t)) }) }
    const next = { ...made[name] }
    if (p.visible === true) delete next.off
    if (p.visible === false) next.off = true
    if (p.render === true) delete next.unshot
    if (p.render === false) next.unshot = true
    if (p.color !== undefined) next.color = normalizeColor(p.color)!
    made[name] = next
    let only = tx.scene.only ? [...tx.scene.only] : [], called = name
    if (p.solo === true && !only.includes(name)) only.push(name)
    if (p.solo === false) only = only.filter((k) => k !== name)
    if (p.rename !== undefined) {
      called = clean(p.rename, "rename")
      const there = [...had.keys()].filter((k) => !inside(k) && (k === called || k.startsWith(`${called}/`))).length || called in made ? [...tx.objects.values()].filter((o) => isIn(o, called)).length : -1
      if (called !== name && there >= 0 && !p.merge) throw new KultureError("bad_params", `Ya hay una colección "${called}", con ${there} objeto${there === 1 ? "" : "s"}.`, { path: "rename", hint: "Otro nombre, o merge: true para juntar las dos en una (después no se sabe qué era de cada una).", example: { name, rename: called, merge: true } })
      const to = (k: string): string => (inside(k) ? called + k.slice(name.length) : k)
      for (const o of [...tx.objects.values()]) if (o.tags.some(inside)) tx.update(o.id, { tags: [...new Set(o.tags.map(to))] })
      for (const k of Object.keys(made)) if (inside(k)) { const c = made[k]; delete made[k]; made[to(k)] = c }
      only = only.map(to)
    }
    put(made, only)
    const all = [...tx.objects.values()].filter((o) => isIn(o, called)).map((o) => o.id)
    if (all[0]) tx.focus(all[0])
    if (p.visible === true && only.length && !only.some((k) => called === k || called.startsWith(`${k}/`))) tx.warnings.push(`Se ve solo ${only.map((k) => `«${k}»`).join(", ")}: "${called}" está encendida, pero no se ve hasta que se quite con solo: false.`)
    return { name: called, objects: all.length, ids: idRanges(all).slice(0, 40), visible: !made[called]?.off, ...(made[called]?.unshot ? { render: false } : {}), ...(only.length ? { only } : {}) }
  },
})

function clean(v: string, path: string): string {
  const s = v.trim().replace(/^#/, "").replace(/\s*\/\s*/g, "/").replace(/^\/|\/$/g, "")
  if (!s || /[&|!#*]/.test(s) || s.length > 80) throw new KultureError("bad_params", `"${v}" no vale de nombre para una colección.`, { path, hint: "Sin # & | ! ni *, y hasta 80 letras. Con / va dentro de otra: «muebles/salon».", example: EXAMPLE })
  return s
}
