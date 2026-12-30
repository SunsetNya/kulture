// Punto a punto: poner cada vértice de una malla ya hecha donde diga una lista. Con shape() un guion los lee, echa sus cuentas y los devuelve aquí.

import { type Vec3, m4, sig, v3 } from "../math/vec.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { meshInfo } from "./util.ts"

defineOp({
  name: "mesh.reshape",
  label: "Mover cada punto",
  summary: "Lleva cada vértice de una malla a donde diga una lista, uno por uno y por orden: lo que no cabe en una deformación. En un guion, shape(x).points los da (en metros del mundo) y aquí se devuelven cambiados. Las caras, las regiones, los materiales y los modificadores siguen.",
  params: {
    target: S.ref("Objeto de malla."),
    points: S.arr(S.any("[x, y, z], o null para no tocarlo."), "Uno por vértice de su malla (sin contar modificadores), en el orden de shape(x)."),
    offset: S.bool("Son lo que se mueve cada uno, y no a dónde va.", { default: false }),
    space: S.enum(["world", "local"], "En metros del mundo, o en los del objeto.", { default: "world" }),
  },
  examples: [{ target: "triangulo", points: [[0, 0, 0], [1, 0, 0], null], space: "local" }],
  run(tx, p) {
    const o = tx.meshObj(p.target), { mesh } = o, W = worldMatrix(tx.state, o), inv = p.space === "world" ? m4.invert(W) : null, P = new Float64Array(mesh.P), list = p.points as unknown[]
    if (list.length !== mesh.nv) throw new KultureError("bad_params", `"${o.id}" tiene ${mesh.nv} vértices y llegan ${list.length} puntos.`, { path: "points", hint: o.modifiers.length ? "Son los de su malla, antes de los modificadores: shape(x, { modifiers: false }).points. Para tocar lo que sale de ellos, modifier.apply primero." : "Van todos, por orden: shape(x).points los da. Con null, uno se queda donde está." })
    let far = 0, moved = 0
    list.forEach((q, v) => {
      if (q === null) return
      if (!Array.isArray(q) || q.length !== 3 || !q.every((x) => typeof x === "number" && Number.isFinite(x))) throw new KultureError("bad_params", `El punto ${v} no es [x, y, z].`, { path: `points[${v}]`, received: q })
      const own: Vec3 = [mesh.P[v * 3], mesh.P[v * 3 + 1], mesh.P[v * 3 + 2]], to = p.offset ? v3.add(own, inv ? m4.dir(inv, q as unknown as Vec3) : (q as unknown as Vec3)) : inv ? m4.point(inv, q as unknown as Vec3) : (q as unknown as Vec3), d = v3.len(m4.dir(W, v3.sub(to, own)))
      if (d > 1e-12) moved++
      far = Math.max(far, d)
      P.set(to, v * 3)
    })
    // Un efecto que vale cero también vale: es de donde sale, o a donde llega, el que se anima
    if (!moved) return { id: o.id, moved, farthest: 0, ...meshInfo(mesh) }
    const next = mesh.withPositions(P)
    tx.setMesh(o.id, next)
    tx.focus(o.id)
    return { id: o.id, moved, farthest: sig(far), ...meshInfo(next) }
  },
})
