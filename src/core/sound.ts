// Lo que suena en la escena, tal como se guarda: un archivo, un ruido hecho con cuentas o lo que se oye al moverse las cosas (que no se
// guarda: se saca cada vez de cómo se mueven). Qué pinta tiene en muestras lo dice src/sound/.

import type { Vec3 } from "../math/vec.ts"

/** Una capa de un sonido montado: qué suena y lo que se le hace. Cuáles hay, en src/sound/design.ts. */
export type Layer = { readonly [key: string]: any }
/** Un sonido montado por capas: cada capa, dónde suena y con qué estilo. */
export type Design = { readonly layers: readonly Layer[]; readonly space?: string; readonly far?: number; readonly style?: string; readonly seconds?: number; readonly drive?: number; readonly bend?: number | readonly (readonly [number, number])[]; /** Que al repetirse no se note dónde empieza. */ readonly lap?: boolean; /** Tiene que cantar: que mande una nota está bien. */ readonly sung?: boolean; readonly seed?: number }
/** Un ruido hecho: un golpe de cierto material y tamaño, un paso, el viento… Las clases, en src/sound/make.ts. */
export type Recipe = { readonly kind: string; readonly stuff?: string; readonly size?: number; readonly pitch?: number; /** Qué se pisa, en las pisadas en nieve. */ readonly ground?: string; readonly seconds?: number; readonly seed?: number; /** Con `kind: "design"`, cómo está montado. */ readonly design?: Design }
export type Sound = {
  readonly id: string
  /** Una de tres. Un archivo de proyectos/, y lo que dura. */
  readonly file?: { readonly path: string; readonly seconds: number }
  readonly make?: Recipe
  /** Los pasos de quien anda y los golpes de lo que cae o choca. `of`: de quién; null, de todos. */
  readonly live?: { readonly steps: boolean; readonly hits: boolean; readonly of: readonly string[] | null; readonly stuff?: string }
  /** En qué segundos de la escena empieza. */
  readonly times: readonly number[]
  /** Desde qué segundo suyo, y cuánto se oye: sin decirlo, entero. */
  readonly from: number
  readonly long?: number
  readonly loop: boolean
  /** Decibelios de más o de menos. */
  readonly gain: number
  /** Lo que tarda en entrar y en irse. */
  readonly fade: number
  readonly leave: number
  /** De dónde sale: de un objeto, de un sitio o, null, de todas partes (la música, quien narra). */
  readonly at: string | Vec3 | null
  /** Solo lo que hay entre esos hercios; null en un lado, sin cortar por ahí. */
  readonly band?: readonly [number | null, number | null]
  /** El volumen a lo largo de la escena: [segundo, decibelios que suma], y entre uno y otro va poco a poco. */
  readonly level?: readonly (readonly [number, number])[]
  /** La frase de anim.say que se oye: se cambian y se borran juntas. */
  readonly says?: string
}
/** Cómo se mezcla todo. `loudness`: a cuántos LUFS se pone lo mezclado; null, como salga. `room`: cuánto eco de sala, de 0 a 1. */
export type Mixdown = { readonly volume: number; readonly room: number; readonly loudness: number | null }
export const DEFAULT_MIX: Mixdown = { volume: 0, room: 0.2, loudness: -16 }

/** El nombre con el que se queda: «Caballo al galope» es caballo-al-galope. */
export const soundId = (name: string): string => name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "sonido"
/** El que se llama así, tal cual o como se escribió al ponerlo. */
export const soundCalled = <T extends { readonly id: string }>(all: readonly T[], name: unknown): T | undefined => (typeof name === "string" ? (all.find((x) => x.id === name) ?? all.find((x) => x.id === soundId(name))) : undefined)

/** Los sonidos cuando un objeto cambia de nombre (`to`) o se borra (null): su voz se va con él; lo demás se queda, sin sitio. */
export function soundsAfter(sounds: readonly Sound[], id: string, to: string | null): readonly Sound[] {
  const uses = (s: Sound): boolean => s.at === id || !!s.live?.of?.includes(id)
  if (!sounds.some(uses)) return sounds
  return sounds.flatMap((s): Sound[] => {
    if (!uses(s)) return [s]
    if (s.live?.of?.includes(id)) {
      const of = to === null ? s.live.of.filter((x) => x !== id) : s.live.of.map((x) => (x === id ? to : x))
      return of.length ? [{ ...s, live: { ...s.live, of } }] : []
    }
    return to === null && s.says !== undefined ? [] : [{ ...s, at: to }]
  })
}
