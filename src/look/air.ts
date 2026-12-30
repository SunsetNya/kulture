// Humo, nubes y fuego en las imágenes de `look`: se cruza cada volumen rayo a rayo con unos pocos pasos, lo justo para
// ver dónde está, qué forma tiene y cuánto tapa. La niebla no se dibuja: aquí hay que poder leer la escena.

import { type Box, type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, worldBox, worldMatrix } from "../core/doc.ts"
import { hexToRgb } from "../core/schema.ts"
import { gridAt } from "../render/haze.ts"
import { bakeVolume } from "../volume/recipe.ts"
import { STOPS, rampOf } from "../gas/glow.ts"

const STEPS = 28
const boxCorners = (b: Box): Vec3[] => Array.from({ length: 8 }, (_, i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]])
/** Dónde cae cada volumen en la imagen final y cuántos píxeles tiñe. */
export type AirSpot = { id: string; px: [number, number, number, number]; pixels: number; top: [number, number] }
type View = {
  /** Tamaño de la imagen final y muestras por lado de cada píxel. */
  SW: number; SH: number; ss: number
  vp: Mat4; ortho: boolean; eye: Vec3
  /** Hacia la cámara y hacia la luz de taller. */
  dir: Vec3; key: Vec3
  color: Float32Array; depth: Float32Array; who: ArrayLike<number>
  project: (p: Vec3) => [number, number, number, boolean]
  grey: boolean
}

export function drawAir(state: State, list: Obj[], v: View): AirSpot[] {
  if (!list.length) return []
  const { SW, SH, ss, color, depth, who } = v, W = SW * ss, back = m4.invert(v.vp), spots: AirSpot[] = []
  const behind = (x: number, y: number, z: number): Vec3 => {
    const w = back[3] * x + back[7] * y + back[11] * z + back[15], p = m4.point(back, [x, y, z])
    return [p[0] / w, p[1] / w, p[2] / w]
  }
  // De lejos a cerca, uno encima de otro
  const far = (o: Obj): number => {
    const b = worldBox(state, o)
    return -v3.dot(v3.sub(v3.scale(v3.add(b.min, b.max), 0.5), v.eye), v.dir)
  }
  for (const o of [...list].sort((a, b) => far(b) - far(a))) {
    const def = o.volume!, b = bakeVolume(def), box = worldBox(state, o), corners = boxCorners(box).map(v.project)
    if (!(b.sigma > 0)) continue
    // Con la cámara dentro o al lado, puede salir por cualquier parte
    const near = corners.some((c) => !c[3]), X = corners.map((c) => c[0] / ss), Y = corners.map((c) => c[1] / ss)
    const x0 = near ? 0 : Math.max(0, Math.floor(Math.min(...X))), x1 = near ? SW - 1 : Math.min(SW - 1, Math.ceil(Math.max(...X))), y0 = near ? 0 : Math.max(0, Math.floor(Math.min(...Y))), y1 = near ? SH - 1 : Math.min(SH - 1, Math.ceil(Math.max(...Y)))
    const inv = m4.invert(worldMatrix(state, o)), [sx, sy, sz] = def.size, [nx, ny, nz] = b.cells, lo = b.part?.lo ?? [0, 0, 0], wide = b.part?.size ?? [1, 1, 1], read = (g: Uint8Array, x: number, y: number, z: number): number => { const u = (x - lo[0]) / wide[0], w = (y - lo[1]) / wide[1], h = (z - lo[2]) / wide[2]; return u <= 0 || w <= 0 || h <= 0 || u >= 1 || w >= 1 || h >= 1 ? 0 : gridAt(g, nx, ny, nz, u, w, h) }, at = (x: number, y: number, z: number): number => read(b.grid, x, y, z)
    // Lo simulado brilla por su calor: aquí, con los colores de su tabla ya suavizados para una imagen
    const heat = b.heat && def.glow && !v.grey ? b.heat : null, ramp = heat && rampOf(def)
    const unit = (p: Vec3): Vec3 => { const q = m4.point(inv, p); return [q[0] / sx + 0.5, q[1] / sy + 0.5, q[2] / sz] }
    const k0 = unit([0, 0, 0]), k1 = unit(v.key), lit = v3.sub(k1, k0), reach = 0.22 / Math.max(1e-9, Math.hypot(...lit)), lx = lit[0] * reach, ly = lit[1] * reach, lz = lit[2] * reach, deep = 0.22 * Math.min(sx, sy, sz) * b.sigma
    const base: Vec3 = v.grey ? [0.7, 0.7, 0.72] : (hexToRgb(def.color) as Vec3), hot = def.glow && !v.grey ? hexToRgb(def.glow.color) : null, edge = def.glow && !v.grey ? hexToRgb(def.glow.edge) : null
    let a0 = SW, a1 = -1, b0 = SH, b1 = -1, pixels = 0
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const nx2 = ((x + 0.5) / SW) * 2 - 1, ny2 = 1 - ((y + 0.5) / SH) * 2, p0 = behind(nx2, ny2, -1), p1 = behind(nx2, ny2, 1), from = v.ortho ? p0 : v.eye, d = v3.norm(v3.sub(p1, from)), along = -v3.dot(d, v.dir)
        // Lo sólido que haya en ese píxel lo corta
        let stop = Infinity
        const i = (y * ss) * W + x * ss
        if (who[i]) stop = v.ortho ? ((1 - depth[i]) / 2) * v3.dist(p0, p1) : 1 / depth[i] / along
        const u0 = unit(from), u1 = v3.sub(unit(v3.add(from, d)), u0)
        let ta = 0, tb = stop
        for (let c = 0; c < 3; c++) {
          const q = 1 / (Math.abs(u1[c]) < 1e-12 ? 1e-12 : u1[c]), m = -u0[c] * q, n = (1 - u0[c]) * q
          ta = Math.max(ta, Math.min(m, n))
          tb = Math.min(tb, Math.max(m, n))
        }
        if (!(tb > ta)) continue
        const dt = (tb - ta) / STEPS, long = Math.hypot(u1[0] * sx, u1[1] * sy, u1[2] * sz) * dt, rate = b.sigma * long
        let T = 1, r = 0, g = 0, bl = 0, fr = 0, fg = 0, fb = 0
        for (let s = 0; s < STEPS && T > 0.01; s++) {
          const t = ta + (s + 0.5) * dt, px = u0[0] + u1[0] * t, py = u0[1] + u1[1] * t, pz = u0[2] + u1[2] * t, n = at(px, py, pz)
          if (heat) { const k = 3 * Math.min(STOPS - 1, Math.round(Math.sqrt(read(heat, px, py, pz)) * (STOPS - 1))), e = T * long; if (k) (fr += e * ramp![k]), (fg += e * ramp![k + 1]), (fb += e * ramp![k + 2]) }
          if (!(n > 0)) continue
          const e = 1 - Math.exp(-rate * n)
          if (hot && edge && !def.film) {
            r += T * e * (edge[0] + (hot[0] - edge[0]) * n)
            g += T * e * (edge[1] + (hot[1] - edge[1]) * n)
            bl += T * e * (edge[2] + (hot[2] - edge[2]) * n)
          } else {
            // Una mirada hacia la luz basta para que se vea el bulto
            const l = 0.42 + 0.62 * Math.exp(-deep * (at(px + lx * 0.4, py + ly * 0.4, pz + lz * 0.4) + at(px + lx, py + ly, pz + lz)) * 0.5)
            r += T * e * base[0] * l
            g += T * e * base[1] * l
            bl += T * e * base[2] * l
          }
          T *= 1 - e
        }
        // La luz del fuego, llevada a lo que cabe en una imagen; y donde brilla, tapa
        if (fr + fg + fb > 0) { const s = (x: number): number => { const y = 1 - Math.exp(-0.16 * x); return y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055 }, a = s(fr), c = s(fg), d = s(fb), m = Math.max(a, c, d); r = r * (1 - m) + a; g = g * (1 - m) + c; bl = bl * (1 - m) + d; T *= 1 - m }
        if (T > 0.985) continue
        pixels++
        a0 = Math.min(a0, x)
        a1 = Math.max(a1, x)
        b0 = Math.min(b0, y)
        b1 = Math.max(b1, y)
        // El fuego se suma a lo de detrás; aquí se dibuja algo más lleno de lo que tapa para que se lea
        const thick = hot && !def.film, keep = thick ? T * T : T, k = thick ? (1 - keep) / (1 - T) : 1
        for (let sy2 = 0; sy2 < ss; sy2++) for (let sx2 = 0; sx2 < ss; sx2++) {
          const j = ((y * ss + sy2) * W + x * ss + sx2) * 3
          color[j] = color[j] * keep + r * k
          color[j + 1] = color[j + 1] * keep + g * k
          color[j + 2] = color[j + 2] * keep + bl * k
        }
      }
    if (!pixels) continue
    const top = v.project([(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]])
    spots.push({ id: o.id, px: [a0, b0, a1, b1], pixels, top: top[3] ? [top[0] / ss, top[1] / ss] : [(a0 + a1) / 2, b0] })
  }
  return spots
}
