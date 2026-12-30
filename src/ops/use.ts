// «Abre la puerta», «cierra el cajón», «empuja la caja hasta ahí»: ir, ponerse donde no estorbe, echar la mano al tirador, moverla con ella
// y soltarla. De qué lado está la bisagra, si se empuja o se tira y dónde hay que ponerse para que la hoja no le dé a uno, se decide aquí. Lo hace
// src/ops/handling.ts.

import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { handle } from "./handling.ts"

defineOp({
  name: "anim.use",
  label: "Abrir, cerrar, empujar",
  summary:
    "Un personaje abre o cierra una puerta o un cajón, o empuja algo pesado por el suelo, todo en una orden: anda hasta donde no estorbe, echa la mano al tirador (la pieza que se llame tirador, pomo, asa…, o la hoja), la mueve con ella y la suelta. Se le puede dar la puerta entera, con su marco, o el mueble entero: abre la hoja o el cajón que tenga más a mano, y con do: close cierra el último que abrió. Una hoja gira sobre su bisagra; un cajón sale recto. Una puerta se abre hacia donde da su bisagra o, si no se ve, se empuja si detrás hay sitio y si no se tira de ella. close deshace lo que abrió. Devuelve en qué segundo la toca y en cuál la suelta.",
  params: {
    target: S.ref("Lo que mueve: la puerta (entera o su hoja), la ventana, el cajón, la cómoda, la caja (un objeto o un grupo)."),
    by: S.ref("Quién: un personaje (su esqueleto)."),
    do: S.enum(["open", "close", "push"], "open abre, close cierra, push empuja por el suelo.", { default: "open" }),
    way: S.enum(["push", "pull"], "Con una puerta: empujarla o tirar de ella. Sin decirlo, empujarla si detrás hay sitio.", { optional: true }),
    hinge: S.enum(["left", "right"], "De qué lado tiene la bisagra, visto por quien la abre. Sin decirlo, del contrario al tirador.", { optional: true }),
    degrees: S.num("Cuántos grados abre una puerta.", { default: 90, min: 5, max: 180 }),
    distance: S.num("Metros que sale un cajón, o que empuja una caja. Un cajón, sin decirlo, tres cuartos de lo que tiene de fondo.", { optional: true, min: 0.01, max: 100 }),
    to: S.vec3("push: hasta dónde, en línea recta (la mitad de su base).", { optional: true }),
    name: S.str("Nombre de la orden. Si el personaje ya tiene una así, la sustituye entera.", { optional: true }),
    start: S.num("Segundo en que empieza. Sin decirlo, detrás de lo que ya haga.", { optional: true, min: 0 }),
  },
  examples: [{ target: "puerta", by: "esqueleto" }, { target: "cajon", by: "esqueleto", do: "close" }, { target: "caja", by: "esqueleto", do: "push", to: [2, 0, 0] }],
  run: handle,
})
