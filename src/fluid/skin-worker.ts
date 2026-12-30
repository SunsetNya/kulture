// Un hilo que hace pieles: las de los fotogramas que le tocan. Toca el timbre cada vez que deja una.

import type { MessagePort } from "node:worker_threads"
import { given, over } from "../core/threads.ts"
import { type Mould, skinner } from "./skin.ts"

const { mould, frames, port, bell } = given<{ mould: Mould; frames: (Float32Array | null)[]; port: MessagePort; bell: Int32Array }>()
try {
  const skin = skinner(mould)
  frames.forEach((P, i) => {
    if (!P || over()) return
    const made = skin(P)
    port.postMessage({ i, skin: made }, [made.P.buffer as ArrayBuffer, made.Q.buffer as ArrayBuffer].filter((b) => b.byteLength))
    Atomics.add(bell, 0, 1)
    Atomics.notify(bell, 0)
  })
} catch {
  Atomics.add(bell, 1, 1)
  Atomics.add(bell, 0, 1)
  Atomics.notify(bell, 0)
}
