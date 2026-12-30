// «Siéntate en la silla», «salta el charco», «saluda a Luis»: un personaje hace algo que sabe hacer cualquiera, sin claves ni poses. Aquí se
// mira la escena (dónde está el asiento, cuánto hay que saltar, si llega desde donde está), se camina hasta el sitio si hace falta, y se encadena
// con lo que hiciera antes. Lo hace
// src/ops/perform.ts; cómo se mueve el cuerpo está en src/rig/acts.ts.

import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { DANCES, DOES } from "../rig/does.ts"
import { perform } from "./perform.ts"

defineOp({
  name: "anim.act",
  label: "Hacer algo",
  summary:
    "Un personaje hace algo que sabe hacer cualquiera, a la medida de su cuerpo y sin poner una clave. Con todo el cuerpo: sit { on } se sienta en una silla de la escena o, sin on, en el suelo, stand se levanta de como esté, crouch en cuclillas, kneel rodilla en tierra, lie se tumba (con on, en una cama o un sofá), crawl { to } gatea, climb { on } trepa a algo alto, jump { to | distance | height } salta, fall se cae, dance { seconds } baila, wait espera sin quedarse tieso, también sentado. Encima de lo que esté haciendo (andar, estar sentado): wave saluda, clap aplaude, talk habla con las manos, point { at } señala, look mira alrededor o { at } a algo, nod, shake, shrug, cheer. Con peso y anticipación: el tronco se echa lo justo para no caerse y en el aire manda la gravedad. Si está lejos, va andando; en una cuesta o un escalón, cada pie va a su altura; lo que lleve en las manos va con él. Si no cabe, dice qué estorba. Se encadenan: cada una sale de como lo dejó la anterior, y quien está sentado se levanta antes de andar. Devuelve cuándo empieza y cuándo acaba.",
  params: {
    target: S.ref("Personaje (su esqueleto)."),
    do: S.enum([...DOES], "Qué hace."),
    on: S.ref("sit: en qué se sienta: una silla, un banco, una cama, una caja; sin decirlo, en el suelo. lie: en qué se acuesta: una cama, un sofá; sin decirlo, en el suelo. climb: a qué se sube.", { optional: true }),
    side: S.enum(["front", "back", "left", "right"], "sit: por qué lado del asiento, si no tiene respaldo que lo diga.", { optional: true }),
    to: S.vec3("jump: a qué punto (puede estar más alto o más bajo). crawl: hasta dónde gatea.", { optional: true }),
    distance: S.num("jump, crawl: metros hacia delante.", { optional: true, min: 0, max: 50 }),
    height: S.num("jump: metros que sube el cuerpo por encima de donde sale. crouch: metros que baja la cadera.", { optional: true, min: 0.01, max: 20 }),
    at: S.any("wave, point, look: a quién o a qué: un objeto, un punto o { object, bone, at }.", { optional: true, names: "object" }),
    hand: S.enum(["left", "right"], "wave, point: con qué mano. Sin decirlo, la derecha, o la del lado de `at`.", { optional: true }),
    times: S.int("wave, clap, nod, shake, cheer: cuántas veces.", { optional: true, min: 1, max: 200 }),
    seconds: S.num("talk, dance, wait, point, look: cuánto dura. Hablando, si ya dice algo (anim.say) en ese rato, las manos van con sus palabras.", { optional: true, min: 0.5, max: 3600 }),
    style: S.enum([...DANCES], "dance: step a un lado y al otro, twist con la cadera, bounce botes con los brazos arriba.", { optional: true }),
    bpm: S.num("dance, clap: a qué ritmo, en golpes por minuto.", { optional: true, min: 40, max: 240 }),
    name: S.str("Nombre de la orden. Si ya tiene una así, la sustituye entera.", { optional: true }),
    start: S.num("Segundo en que empieza. Sin decirlo, detrás de lo que ya haga.", { optional: true, min: 0 }),
    speed: S.num("Lo deprisa que lo hace: 1, lo normal; 0.6, cansado; 1.5, con prisa. En el aire manda la gravedad: ahí no cuenta.", { default: 1, min: 0.2, max: 4 }),
  },
  examples: [{ target: "esqueleto", do: "sit", on: "silla" }, { target: "esqueleto", do: "stand" }, { target: "esqueleto", do: "jump", distance: 1.2 }, { target: "esqueleto", do: "wave", at: "puerta", start: 1 }, { target: "esqueleto", do: "dance", seconds: 6 }, { target: "esqueleto", do: "climb", on: "caja" }, { target: "esqueleto", do: "lie", on: "cama" }],
  run: perform,
})
