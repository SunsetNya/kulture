// Lo que sabe hacer un personaje con anim.act: los nombres y a qué parámetros atiende cada cosa. Aparte, porque la orden los necesita desde
// el principio y lo demás no.

export const DOES = ["sit", "stand", "crouch", "kneel", "lie", "crawl", "climb", "jump", "fall", "dance", "wait", "wave", "clap", "talk", "point", "look", "nod", "shake", "shrug", "cheer"] as const
export type Does = (typeof DOES)[number]
/** Cómo se llaman si no se dice. */
export const NAMES: { readonly [K in Does]: string } = { sit: "sentarse", stand: "levantarse", crouch: "agacharse", kneel: "arrodillarse", lie: "tumbarse", crawl: "gatear", climb: "trepar", jump: "saltar", fall: "caerse", dance: "bailar", wait: "esperar", wave: "saludar", clap: "aplaudir", talk: "hablar", point: "señalar", look: "mirar", nod: "asentir", shake: "negar", shrug: "encogerse", cheer: "vitorear" }
/** Lo que deja el cuerpo en otra postura, en la que se queda. */
export const STAYS: ReadonlySet<Does> = new Set(["sit", "crouch", "kneel", "lie", "crawl", "fall"])
/** Lo que hacen los brazos o la cabeza encima de lo demás: andando, sentado… */
export const OVER: ReadonlySet<Does> = new Set(["wave", "clap", "talk", "point", "look", "nod", "shake", "shrug", "cheer"])
/** De qué son los parámetros que no son de todas. */
export const OF: { readonly [param: string]: readonly Does[] } = { on: ["sit", "climb", "lie"], side: ["sit"], to: ["jump", "crawl"], distance: ["jump", "crawl"], height: ["jump", "crouch"], at: ["wave", "point", "look"], hand: ["wave", "point"], times: ["wave", "clap", "nod", "shake", "cheer"], seconds: ["talk", "dance", "wait", "point", "look"], style: ["dance"], bpm: ["dance", "clap"] }
/** Los estilos de baile. */
export const DANCES = ["step", "twist", "bounce"] as const
