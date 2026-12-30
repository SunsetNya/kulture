// Desde dónde se mira, aparte de quien dibuja: las órdenes solo necesitan esta lista.

export const VIEWS: Record<string, { az: number; el: number; ortho: boolean; es: string }> = {
  front: { az: 0, el: 0, ortho: true, es: "frente" },
  back: { az: 180, el: 0, ortho: true, es: "detrás" },
  right: { az: 90, el: 0, ortho: true, es: "derecha" },
  left: { az: -90, el: 0, ortho: true, es: "izquierda" },
  top: { az: 0, el: 90, ortho: true, es: "arriba" },
  bottom: { az: 0, el: -90, ortho: true, es: "abajo" },
  persp: { az: 35, el: 22, ortho: false, es: "perspectiva" },
  "persp-left": { az: -35, el: 22, ortho: false, es: "perspectiva izq." },
  "persp-back": { az: 145, el: 22, ortho: false, es: "perspectiva trasera" },
  low: { az: 30, el: -12, ortho: false, es: "contrapicado" },
  high: { az: 30, el: 55, ortho: false, es: "picado" },
}
