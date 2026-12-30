// Horneado: lleva las capas de un objeto (que se evalúan en 3D) a imágenes sobre su atlas UV, para que las pueda
// pintar un visor que solo sabe de texturas. Se ejecuta en un hilo de trabajo: solo importa de src/tex y src/math.
// Formato de los mapas y convenio de UV: ver BakeResult y Atlas en src/tex/types.ts.
//
// El mapa de normales se escribe en el marco tangente que three.js calcula por derivadas cuando la geometría no
// trae tangentes (y con normalScale = (1, −1) porque las UV tienen la v hacia abajo): así el visor reconstruye
// exactamente la normal que salió del relieve, sin mandar un atributo más.

import { m4 } from "../math/vec.ts"
import { compileTexture, setFootprint } from "./eval.ts"
import { photoRelief } from "./ir.ts"
import { linearToSrgb } from "./color.ts"
import { type TexPrep, type BakeResult, type BakeMap, SURF, SURF_SIZE } from "./types.ts"

export type BakeInput = {
  /** Las tres esquinas de cada triángulo y, de cada esquina, su posición y su normal suavizada, locales (TriBuffers). */
  corner: Uint32Array
  P: Float32Array
  N: Float32Array
  /** Ranura de material de cada triángulo. */
  slots: Uint16Array | Uint8Array
  /** 6 números por triángulo: UV del atlas. */
  uv: Float32Array
  prep: TexPrep
  /** Lado de la imagen en píxeles. */
  size: number
  /**
   * 9 números por triángulo: tangente por esquina (Atlas.tangent). Si llega, el mapa de normales se escribe en el
   * marco ortonormal de glTF (T, B = N × T, N), que es el que usa quien lee el atributo TANGENT. Sin ella, en el
   * marco que three.js calcula por derivadas (el visor no manda tangentes).
   */
  tangents?: Float32Array
}

/** Qué mapas hacen falta para unos materiales: el de normales solo si hay relieve, el de emisión solo si algo emite. */
export function mapsFor(slots: TexPrep["slots"]): BakeMap[] {
  const maps: BakeMap[] = ["color", "orm"]
  if (slots.some((m) => m.pieces?.by === "tiles" || (m.layers ?? []).some((l) => l.set.height || (l.set.photo && photoRelief(l.set.photo))))) maps.push("normal")
  if (slots.some((m) => m.emissiveStrength > 0 || (m.layers ?? []).some((l) => l.set.emissive !== undefined || l.set.emissiveStrength !== undefined || l.set.photo?.glow))) maps.push("emissive")
  return maps
}

/** ¿La transmisión cambia de un sitio a otro? (una etiqueta sobre una botella, un tapón en el mismo objeto) */
const glassVaries = (slots: TexPrep["slots"]): boolean => slots.some((m) => (m.transmission ?? 0) !== (slots[0].transmission ?? 0) || (m.layers ?? []).some((l) => l.set.transmission !== undefined))

const desk = new Map<string, Float32Array>()
/** Sitio para trabajar, a cero: el mismo de una textura a otra. Una de 1024 pide sesenta megas, y pedirlos cada vez los dejaba a medio soltar. */
function room(what: string, n: number): Float32Array {
  let l = desk.get(what)
  if (!l || l.length < n) desk.set(what, (l = new Float32Array(n)))
  else l.fill(0, 0, n)
  return l.subarray(0, n)
}

/**
 * Rellena los texels vacíos con el color de los ocupados más cercanos (pirámide de medias: «pull-push»).
 * Sin esto, los huecos entre cartas se colarían en los bordes al reducir la textura (mipmaps).
 */
function fillEmpty(data: Float32Array, cover: Uint8Array, size: number, ch: number, fallback: number[]): void {
  type Level = { n: number; v: Float32Array; w: Float32Array }
  const levels: Level[] = []
  const w0 = room("w", size * size)
  for (let i = 0; i < w0.length; i++) w0[i] = cover[i] ? 1 : 0
  levels.push({ n: size, v: data, w: w0 })
  // Bajar: cada nivel es la media (ponderada por ocupación) de 2×2 del anterior
  while (levels[levels.length - 1].n > 1) {
    const src = levels[levels.length - 1], n = src.n >> 1
    const v = room(`v${n}`, n * n * ch), w = room(`w${n}`, n * n)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        let sw = 0
        const o = (y * n + x) * ch
        for (let k = 0; k < 4; k++) {
          const si = (y * 2 + (k >> 1)) * src.n + x * 2 + (k & 1)
          const sw1 = src.w[si]
          if (!sw1) continue
          sw += sw1
          for (let c = 0; c < ch; c++) v[o + c] += src.v[si * ch + c] * sw1
        }
        if (sw > 0) {
          for (let c = 0; c < ch; c++) v[o + c] /= sw
          w[y * n + x] = 1
        }
      }
    levels.push({ n, v, w })
  }
  const top = levels[levels.length - 1]
  if (!top.w[0]) for (let c = 0; c < ch; c++) top.v[c] = fallback[c]
  // Subir: lo vacío de cada nivel hereda del nivel de encima
  for (let l = levels.length - 2; l >= 0; l--) {
    const dst = levels[l], src = levels[l + 1]
    for (let y = 0; y < dst.n; y++)
      for (let x = 0; x < dst.n; x++) {
        const i = y * dst.n + x
        if (dst.w[i]) continue
        const si = ((y >> 1) * src.n + (x >> 1)) * ch
        for (let c = 0; c < ch; c++) dst.v[i * ch + c] = src.v[si + c]
      }
  }
}

/** Hornea las texturas de un objeto. Ver BakeResult. */
export function bakeTexture(inp: BakeInput): BakeResult {
  const { corner: C, P, N: Nn, uv, prep } = inp
  const size = inp.size, n = size * size
  const tex = compileTexture(prep)
  const maps = mapsFor(prep.slots)
  const wantNormal = maps.includes("normal"), wantEm = maps.includes("emissive")
  const m = prep.toTex, nm = m4.normalMatrix(m)
  const col = room("col", n * 4), orm = room("orm", n * 2)
  const nrm = wantNormal ? room("nrm", n * 3) : null, em = wantEm ? room("em", n * 3) : null, glass = glassVaries(prep.slots) ? room("glass", n) : null
  const cover = new Uint8Array(n)
  const out = new Float64Array(SURF_SIZE), g = new Float64Array(3)
  const nslots = prep.slots.length
  const TG = inp.tangents ?? null
  const nt = Math.floor(C.length / 3)
  for (let t = 0; t < nt; t++) {
    const o = t * 9
    const x0 = uv[t * 6] * size, y0 = uv[t * 6 + 1] * size, x1 = uv[t * 6 + 2] * size, y1 = uv[t * 6 + 3] * size, x2 = uv[t * 6 + 4] * size, y2 = uv[t * 6 + 5] * size
    const area2 = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    if (!(Math.abs(area2) > 1e-12)) continue
    const inv = 1 / area2, absA = Math.abs(area2)
    // Distancia (en texels) a cada lado por unidad de coordenada baricéntrica
    const d0 = absA / (Math.hypot(x2 - x1, y2 - y1) || 1), d1 = absA / (Math.hypot(x0 - x2, y0 - y2) || 1), d2 = absA / (Math.hypot(x1 - x0, y1 - y0) || 1)
    const bx0 = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 1.5)), bx1 = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2) + 1.5))
    const by0 = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 1.5)), by1 = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2) + 1.5))
    const slot = inp.slots[t] < nslots ? inp.slots[t] : 0
    const relief = wantNormal && tex.hasHeight(slot)
    // Marco tangente del triángulo, como lo calcula three por derivadas (ver cabecera)
    const p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3
    const q0x = P[q] - P[p], q0y = P[q + 1] - P[p + 1], q0z = P[q + 2] - P[p + 2]
    const q1x = P[r] - P[p], q1y = P[r + 1] - P[p + 1], q1z = P[r + 2] - P[p + 2]
    const s0x = uv[t * 6 + 2] - uv[t * 6], s0y = uv[t * 6 + 3] - uv[t * 6 + 1], s1x = uv[t * 6 + 4] - uv[t * 6], s1y = uv[t * 6 + 5] - uv[t * 6 + 1]
    // Paso del gradiente de altura: medio texel, en metros del espacio de patrón
    const cx = q0y * q1z - q0z * q1y, cy = q0z * q1x - q0x * q1z, cz = q0x * q1y - q0y * q1x
    const a3 = Math.hypot(cx, cy, cz) / 2
    const eps = Math.max(1e-7, 0.5 * Math.sqrt(a3 / (absA / 2)) * (Math.hypot(m[0], m[1], m[2]) || 1))
    // Lo más fino que un texel se hornea ya fundido en su media
    setFootprint(eps * 2)
    for (let y = by0; y <= by1; y++)
      for (let x = bx0; x <= bx1; x++) {
        const px = x + 0.5, py = y + 0.5
        const b0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * inv
        const b1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * inv
        const b2 = 1 - b0 - b1
        const inside = b0 >= 0 && b1 >= 0 && b2 >= 0
        const i = y * size + x
        if (inside) {
          if (cover[i] === 2) continue
        } else {
          // Franja de 1,5 texels alrededor del triángulo: se evalúa de verdad (posición extrapolada) para que el
          // filtrado en el borde de la carta no mezcle con un color inventado
          if (cover[i] || b0 * d0 < -1.5 || b1 * d1 < -1.5 || b2 * d2 < -1.5) continue
        }
        const lx = b0 * P[p] + b1 * P[q] + b2 * P[r], ly = b0 * P[p + 1] + b1 * P[q + 1] + b2 * P[r + 1], lz = b0 * P[p + 2] + b1 * P[q + 2] + b2 * P[r + 2]
        let nx = b0 * Nn[p] + b1 * Nn[q] + b2 * Nn[r], ny = b0 * Nn[p + 1] + b1 * Nn[q + 1] + b2 * Nn[r + 1], nz = b0 * Nn[p + 2] + b1 * Nn[q + 2] + b2 * Nn[r + 2]
        let l = Math.hypot(nx, ny, nz)
        if (!(l > 1e-9)) continue
        nx /= l
        ny /= l
        nz /= l
        const qx = m[0] * lx + m[4] * ly + m[8] * lz + m[12], qy = m[1] * lx + m[5] * ly + m[9] * lz + m[13], qz = m[2] * lx + m[6] * ly + m[10] * lz + m[14]
        let tx = nm[0] * nx + nm[4] * ny + nm[8] * nz, ty = nm[1] * nx + nm[5] * ny + nm[9] * nz, tz = nm[2] * nx + nm[6] * ny + nm[10] * nz
        l = Math.hypot(tx, ty, tz) || 1
        tx /= l
        ty /= l
        tz /= l
        tex.surface(slot, qx, qy, qz, tx, ty, tz, t, 0, out)
        cover[i] = inside ? 2 : 1
        col[i * 4] = out[SURF.R]
        col[i * 4 + 1] = out[SURF.G]
        col[i * 4 + 2] = out[SURF.B]
        col[i * 4 + 3] = out[SURF.OPACITY]
        orm[i * 2] = out[SURF.ROUGHNESS]
        orm[i * 2 + 1] = out[SURF.METALLIC]
        if (glass) glass[i] = out[SURF.TRANSMISSION]
        if (em) {
          em[i * 3] = out[SURF.ER]
          em[i * 3 + 1] = out[SURF.EG]
          em[i * 3 + 2] = out[SURF.EB]
        }
        if (!nrm) continue
        let a = 0, b = 0, c = 1
        if (relief) {
          if (tex.hasSlope(slot)) tex.heightGradient(slot, qx, qy, qz, tx, ty, tz, t, eps, g)
          else {
            // Diferencias hacia delante (4 tomas de altura en vez de 6): de sobra para una vista previa
            const h0 = tex.height(slot, qx, qy, qz, tx, ty, tz, t)
            g[0] = (tex.height(slot, qx + eps, qy, qz, tx, ty, tz, t) - h0) / eps
            g[1] = (tex.height(slot, qx, qy + eps, qz, tx, ty, tz, t) - h0) / eps
            g[2] = (tex.height(slot, qx, qy, qz + eps, tx, ty, tz, t) - h0) / eps
          }
          // El gradiente pasa del espacio de patrón al local con la traspuesta de la matriz
          let hx = m[0] * g[0] + m[1] * g[1] + m[2] * g[2], hy = m[4] * g[0] + m[5] * g[1] + m[6] * g[2], hz = m[8] * g[0] + m[9] * g[1] + m[10] * g[2]
          const dn = hx * nx + hy * ny + hz * nz
          hx -= dn * nx
          hy -= dn * ny
          hz -= dn * nz
          const hl = Math.hypot(hx, hy, hz)
          if (hl > 1e-9) {
            const k = hl > 4 ? 4 / hl : 1
            let px2 = nx - hx * k, py2 = ny - hy * k, pz2 = nz - hz * k
            const pl = Math.hypot(px2, py2, pz2)
            px2 /= pl
            py2 /= pl
            pz2 /= pl
            if (TG) {
              // Marco de glTF: la tangente interpolada, enderezada contra la normal, y B = N × T
              let Tx = b0 * TG[o] + b1 * TG[o + 3] + b2 * TG[o + 6], Ty = b0 * TG[o + 1] + b1 * TG[o + 4] + b2 * TG[o + 7], Tz = b0 * TG[o + 2] + b1 * TG[o + 5] + b2 * TG[o + 8]
              const dt = Tx * nx + Ty * ny + Tz * nz
              Tx -= dt * nx
              Ty -= dt * ny
              Tz -= dt * nz
              const tl = Math.hypot(Tx, Ty, Tz)
              if (tl > 1e-9) {
                Tx /= tl
                Ty /= tl
                Tz /= tl
                const Bx = ny * Tz - nz * Ty, By = nz * Tx - nx * Tz, Bz = nx * Ty - ny * Tx
                a = px2 * Tx + py2 * Ty + pz2 * Tz
                b = px2 * Bx + py2 * By + pz2 * Bz
                c = px2 * nx + py2 * ny + pz2 * nz
              }
              nrm[i * 3] = a * 0.5 + 0.5
              nrm[i * 3 + 1] = b * 0.5 + 0.5
              nrm[i * 3 + 2] = c * 0.5 + 0.5
              continue
            }
            // T y B de three: perpendiculares a la normal, con T·q = Δu y B·q = Δv sobre el triángulo
            const ax = q1y * nz - q1z * ny, ay = q1z * nx - q1x * nz, az = q1x * ny - q1y * nx // q1 × n
            const cx2 = ny * q0z - nz * q0y, cy2 = nz * q0x - nx * q0z, cz2 = nx * q0y - ny * q0x // n × q0
            let Tx = ax * s0x + cx2 * s1x, Ty = ay * s0x + cy2 * s1x, Tz = az * s0x + cz2 * s1x
            let Bx = -(ax * s0y + cx2 * s1y), By = -(ay * s0y + cy2 * s1y), Bz = -(az * s0y + cz2 * s1y)
            const k2 = 1 / Math.sqrt(Math.max(Tx * Tx + Ty * Ty + Tz * Tz, Bx * Bx + By * By + Bz * Bz) || 1)
            Tx *= k2
            Ty *= k2
            Tz *= k2
            Bx *= k2
            By *= k2
            Bz *= k2
            const tt = Tx * Tx + Ty * Ty + Tz * Tz, tb = Tx * Bx + Ty * By + Tz * Bz, bb = Bx * Bx + By * By + Bz * Bz
            const det = tt * bb - tb * tb
            if (det > 1e-12) {
              const r1 = px2 * Tx + py2 * Ty + pz2 * Tz, r2 = px2 * Bx + py2 * By + pz2 * Bz
              a = (r1 * bb - r2 * tb) / det
              b = (r2 * tt - r1 * tb) / det
              c = px2 * nx + py2 * ny + pz2 * nz
              const al = Math.hypot(a, b, c) || 1
              a /= al
              b /= al
              c /= al
            }
          }
        }
        nrm[i * 3] = a * 0.5 + 0.5
        nrm[i * 3 + 1] = b * 0.5 + 0.5
        nrm[i * 3 + 2] = c * 0.5 + 0.5
      }
  }
  setFootprint(0)
  // Valor de relleno si el objeto no cubre nada: el material base de la primera ranura
  tex.surface(0, 0, 0, 0, 0, 0, 1, 0, 1, out)
  fillEmpty(col, cover, size, 4, [out[0], out[1], out[2], out[SURF.OPACITY]])
  fillEmpty(orm, cover, size, 2, [out[SURF.ROUGHNESS], out[SURF.METALLIC]])
  if (nrm) fillEmpty(nrm, cover, size, 3, [0.5, 0.5, 1])
  if (em) fillEmpty(em, cover, size, 3, [0, 0, 0])
  if (glass) fillEmpty(glass, cover, size, 1, [out[SURF.TRANSMISSION]])

  // Recortado (hojas, rejas) o translúcido: en lo recortado casi todo se ve entero o no se ve
  let part = 0, none = 0
  for (let i = 0; i < n; i++) if (cover[i]) {
    const a = col[i * 4 + 3]
    if (a < 0.1) none++
    else if (a < 0.9) part++
  }
  const alpha = !part && !none ? "opaque" : part < none ? "mask" : "blend"
  if (alpha === "mask") {
    // El color de los huecos (el fondo de la foto) asomaría en el borde al reducir la imagen: se cambia por el de al lado
    const seen = Uint8Array.from({ length: n }, (_, i) => (cover[i] && col[i * 4 + 3] >= 0.5 ? 1 : 0)), rgb = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = col[i * 4 + c]
    fillEmpty(rgb, seen, size, 3, [out[0], out[1], out[2]])
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) col[i * 4 + c] = rgb[i * 3 + c]
  }

  const q8 = (v: number) => {
    const k = Math.round(v * 255)
    return k < 0 ? 0 : k > 255 ? 255 : k
  }
  const res: BakeResult = { size, maps: {}, maxEmission: 0, alpha, glass: !!glass }
  const color = new Uint8Array(n * 4), ormMap = new Uint8Array(n * 4)
  for (let i = 0; i < n; i++) {
    color[i * 4] = q8(linearToSrgb(col[i * 4]))
    color[i * 4 + 1] = q8(linearToSrgb(col[i * 4 + 1]))
    color[i * 4 + 2] = q8(linearToSrgb(col[i * 4 + 2]))
    color[i * 4 + 3] = alpha === "opaque" ? 255 : q8(col[i * 4 + 3])
    ormMap[i * 4] = glass ? q8(glass[i]) : 255
    ormMap[i * 4 + 1] = q8(orm[i * 2])
    ormMap[i * 4 + 2] = q8(orm[i * 2 + 1])
    ormMap[i * 4 + 3] = 255
  }
  res.maps.color = color
  res.maps.orm = ormMap
  if (nrm) {
    const out8 = new Uint8Array(n * 4)
    for (let i = 0; i < n; i++) {
      out8[i * 4] = q8(nrm[i * 3])
      out8[i * 4 + 1] = q8(nrm[i * 3 + 1])
      out8[i * 4 + 2] = q8(nrm[i * 3 + 2])
      out8[i * 4 + 3] = 255
    }
    res.maps.normal = out8
  }
  if (em) {
    let max = 0
    for (let i = 0; i < n * 3; i++) if (em[i] > max) max = em[i]
    res.maxEmission = max
    const out8 = new Uint8Array(n * 4)
    const k = max > 0 ? 1 / max : 0
    for (let i = 0; i < n; i++) {
      out8[i * 4] = q8(linearToSrgb(em[i * 3] * k))
      out8[i * 4 + 1] = q8(linearToSrgb(em[i * 3 + 1] * k))
      out8[i * 4 + 2] = q8(linearToSrgb(em[i * 3 + 2] * k))
      out8[i * 4 + 3] = 255
    }
    res.maps.emissive = out8
  }
  return res
}
