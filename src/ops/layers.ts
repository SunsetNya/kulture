// Las capas en que se reparte la imagen (src/core/layers.ts).

import { layersOf, sortLayers } from "../core/layers.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"

defineOp({
  name: "scene.layers",
  label: "Repartir en capas",
  summary: "Reparte la imagen en capas con nombre, de atrás adelante, para retocarlas por separado: render { layers: true } las saca todas de una vez y, puestas una encima de otra, dan la imagen entera. Cada objeto sale en la suya con la luz, las sombras y los reflejos de siempre, y cortado por lo que tiene delante en las de detrás. Lo que no esté en ninguna va en otra, al fondo.",
  params: {
    layers: S.any("La lista entera, de atrás adelante: [{ name, show }]. `show`: ids (un grupo, con todo lo suyo), \"rest\" (los que no están en otra) o \"shadow\" (la sombra del suelo invisible; si nadie la pide, va en la de más atrás). Además: alone: true (sin sombras ni reflejos de lo demás), material (todo de ese material), lights (solo la luz de esas, o de lo que brilla; \"environment\", el entorno) y apart: true (una versión más, que no se junta con las otras y puede repetir objetos). [] las quita.", { names: "object" }),
  },
  examples: [{ layers: [{ name: "fondo", show: "rest" }, { name: "producto", show: ["caja"] }] }, { layers: [{ name: "fondo", show: "rest" }, { name: "sombras", show: "shadow" }, { name: "botella", show: "botella" }, { name: "arcilla", show: "rest", material: "piel", apart: true }] }],
  run(tx, p) {
    const list = Array.isArray(p.layers) ? p.layers : [p.layers]
    if (!list.length) {
      const was = tx.scene.layers ?? []
      tx.setScene({ layers: undefined })
      return { removed: was.map((l) => l.name) }
    }
    const all = layersOf(list, tx.state), { layers, of, notes } = sortLayers(tx.state, all)
    tx.setScene({ layers: all })
    tx.warnings.push(...notes)
    return { layers: layers.map((l, i) => ({ name: l.name, ...(l.apart ? { apart: true } : { objects: [...of.values()].filter((k) => k === i).length }) })) }
  },
})
