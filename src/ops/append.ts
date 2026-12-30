// object.append: traer de otro proyecto de Kulture lo que se diga, tal como estaba: mallas, esqueletos con sus animaciones, luces, cámaras y materiales.

import { m4 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { descendants, worldMatrix } from "../core/doc.ts"
import { loadProject } from "../io/files.ts"
import { findModel } from "../tex/photos.ts"

const match = (pattern: string, id: string): boolean => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(id)

defineOp({
  name: "object.append",
  label: "Traer de otro proyecto",
  summary:
    "Trae a esta escena objetos de otro proyecto de Kulture, con todo lo suyo: lo que cuelga de ellos, sus materiales, su esqueleto con sus poses y animaciones, y lo que hacen a lo largo del tiempo. Así un personaje, un decorado y un objeto se hacen cada uno en su archivo y se juntan en cada plano. No trae los ajustes de la escena (cielo, fondo, cámara activa) ni los sonidos.",
  params: {
    file: S.str('El proyecto, dentro de proyectos/ ("ana.kulture.json" o "ana").'),
    objects: S.words('Qué se trae, por su id; vale el asterisco ("salon-*"). Sin decirlo, todo.', { optional: true }),
    without: S.words("Lo que no se trae, aunque cuelgue de lo elegido: { without: ['luz-*', 'cam-*'] }.", { optional: true }),
    replace: S.bool("Si aquí ya hay algo con el mismo nombre, se cambia por lo que llega. Sin ello, es un error.", { default: false }),
  },
  examples: [{ file: "ana", without: ["luz-*", "cam-*"] }, { file: "salon", objects: ["sofa*", "mesa"] }, { file: "espada", replace: true }],
  run(tx, p) {
    const found = findModel(/\.json$/i.test(p.file) ? p.file : `${p.file}.kulture.json`, [".kulture.json"]), { state } = loadProject(found.file), ids = [...state.objects.keys()], picked = new Set<string>()
    for (const [k, w] of ((p.objects ?? ["*"]) as string[]).entries()) {
      const some = ids.filter((id) => match(w, id))
      if (!some.length) throw new KultureError("not_found", `En "${found.name}" no hay ningún objeto "${w}".`, { path: `objects[${k}]`, hint: `Hay ${ids.length}: ${ids.slice(0, 30).join(", ")}${ids.length > 30 ? "…" : ""}.${suggest(w, ids)}` })
      for (const id of some) picked.add(id), descendants(state, id).forEach((d) => picked.add(d.id))
    }
    for (const w of (p.without ?? []) as string[]) for (const id of ids) if (match(w, id)) picked.delete(id)
    // Una malla con esqueleto no va sin él
    for (const id of [...picked]) { const rig = state.objects.get(id)!.skin?.rig; if (rig && state.objects.has(rig)) picked.add(rig) }
    if (!picked.size) throw new KultureError("no_effect", "No queda nada que traer.", { path: "without" })
    const clash = [...picked].filter((id) => tx.objects.has(id))
    if (clash.length && !p.replace) throw new KultureError("bad_params", `Aquí ya hay ${clash.length === 1 ? `un objeto "${clash[0]}"` : `${clash.length} objetos con los mismos nombres: ${clash.slice(0, 8).join(", ")}${clash.length > 8 ? "…" : ""}`}.`, { path: "file", hint: "Con replace: true se cambian por los que llegan; con without: […] no se traen." })
    const materials = new Set<string>(), differ: string[] = []
    for (const id of picked) {
      const o = state.objects.get(id)!, alone = o.parent !== null && !picked.has(o.parent), at = alone ? m4.decompose(worldMatrix(state, o)) : null
      tx.objects.set(id, { ...o, ...(alone ? { parent: null, t: at!.t, r: at!.r, s: at!.s } : {}) })
      tx.touched.add(id)
      for (const m of o.materials) materials.add(m)
    }
    for (const id of materials) {
      const m = state.materials.get(id)
      if (!m) continue
      const here = tx.materials.get(id)
      if (here && !p.replace) { if (JSON.stringify(here) !== JSON.stringify(m)) differ.push(id); continue }
      tx.materials.set(id, m)
      tx.materialsTouched.add(id)
    }
    if (differ.length) tx.warnings.push(`${differ.length === 1 ? `El material «${differ[0]}» ya existía aquí y es distinto` : `${differ.length} materiales ya existían aquí y son distintos (${differ.slice(0, 6).join(", ")})`}: se queda el de aquí.`)
    const tops = [...picked].filter((id) => { const q = tx.objects.get(id)!.parent; return q === null || !picked.has(q) })
    tx.focus(tops[0])
    return { from: found.name, objects: picked.size, tops: tops.slice(0, 40), materials: materials.size }
  },
})
