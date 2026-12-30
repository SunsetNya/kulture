// Los trazados de SVG: rectas, curvas y arcos, como puntos seguidos.

export type P2 = [number, number]
/** Un tramo de un trazado: sus puntos, y si se cierra. */
export type Track = { points: P2[]; closed: boolean }
/**
 * Lee un trazado SVG (M L H V C S Q T A Z, también en minúscula), con sus coordenadas tal cual: la Y, hacia abajo. `bad` recibe lo que no se entiende; si no
 * lanza nada, vale lo que se haya entendido hasta ahí, como en un navegador. */
export function svgPaths(d: string, steps: number, bad: (why: string) => void): Track[] {
  const loops: Track[] = []
  try { read(d, steps, (why) => { bad(why); throw STOP }, loops) } catch (e) { if (e !== STOP) throw e }
  return loops
}
const STOP = Symbol("hasta aquí")
function read(d: string, steps: number, give: (why: string) => never, loops: Track[]): void {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
  let cur: P2[] = [], x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = "", cx = 0, cy = 0, last = ""
  const bad = (why: string): never => { end(false); return give(why) }
  const num = () => {
    const v = Number(tokens[i++])
    if (!Number.isFinite(v)) bad(`el trazado SVG está incompleto después de "${cmd}".`)
    return v
  }
  /** Las banderas de un arco pueden ir pegadas: 01 son dos. */
  const flag = () => {
    const t = tokens[i]
    if (t && t.length > 1 && (t[0] === "0" || t[0] === "1")) {
      tokens[i] = t.slice(1)
      return Number(t[0])
    }
    return num()
  }
  const end = (closed: boolean) => {
    // Quien cierra repitiendo el primer punto lo dice dos veces
    if (closed && cur.length > 1 && cur[0][0] === cur[cur.length - 1][0] && cur[0][1] === cur[cur.length - 1][1]) cur.pop()
    if (cur.length > 1) loops.push({ points: cur, closed })
    cur = []
  }
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t
      cur.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3])
    }
    cx = x2
    cy = y2
    x = x3
    y = y3
  }
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++]
    else if (!cmd) bad("un trazado SVG empieza por M.")
    const C = cmd.toUpperCase(), rel = cmd !== C, ox = rel ? x : 0, oy = rel ? y : 0
    if (C === "M") {
      end(false)
      x = sx = ox + num()
      y = sy = oy + num()
      cur.push([x, y])
      cmd = rel ? "l" : "L"
    } else if (C === "Z") {
      end(true)
      x = sx
      y = sy
      cur.push([x, y])
      cmd = ""
    } else if (C === "L" || C === "H" || C === "V") {
      if (C !== "V") x = ox + num()
      if (C !== "H") y = oy + num()
      cur.push([x, y])
    } else if (C === "C") {
      const x1 = ox + num(), y1 = oy + num(), x2 = ox + num(), y2 = oy + num()
      cubic(x1, y1, x2, y2, ox + num(), oy + num())
    } else if (C === "S") {
      const x1 = "CS".includes(last) ? 2 * x - cx : x, y1 = "CS".includes(last) ? 2 * y - cy : y, x2 = ox + num(), y2 = oy + num()
      cubic(x1, y1, x2, y2, ox + num(), oy + num())
    } else if (C === "Q" || C === "T") {
      const qx = C === "Q" ? ox + num() : "QT".includes(last) ? 2 * x - cx : x, qy = C === "Q" ? oy + num() : "QT".includes(last) ? 2 * y - cy : y
      const ex = ox + num(), ey = oy + num()
      cubic(x + ((qx - x) * 2) / 3, y + ((qy - y) * 2) / 3, ex + ((qx - ex) * 2) / 3, ey + ((qy - ey) * 2) / 3, ex, ey)
      cx = qx
      cy = qy
    } else if (C === "A") {
      let rx = Math.abs(num()), ry = Math.abs(num())
      const phi = (num() * Math.PI) / 180, large = flag(), sweep = flag(), ex = ox + num(), ey = oy + num()
      const cos = Math.cos(phi), sin = Math.sin(phi), dx = (x - ex) / 2, dy = (y - ey) / 2, px = cos * dx + sin * dy, py = -sin * dx + cos * dy
      if (rx && ry && (dx || dy)) {
        const l = (px * px) / (rx * rx) + (py * py) / (ry * ry)
        if (l > 1) {
          rx *= Math.sqrt(l)
          ry *= Math.sqrt(l)
        }
        const q = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px) / (rx * rx * py * py + ry * ry * px * px)))
        const mx = (q * rx * py) / ry, my = (-q * ry * px) / rx, ccx = cos * mx - sin * my + (x + ex) / 2, ccy = sin * mx + cos * my + (y + ey) / 2
        const a0 = Math.atan2((py - my) / ry, (px - mx) / rx)
        let da = Math.atan2((-py - my) / ry, (-px - mx) / rx) - a0
        if (sweep && da < 0) da += 2 * Math.PI
        if (!sweep && da > 0) da -= 2 * Math.PI
        const n = Math.max(2, Math.ceil((Math.abs(da) / (Math.PI / 2)) * steps))
        for (let k = 1; k <= n; k++) {
          const a = a0 + (da * k) / n, u = rx * Math.cos(a), v = ry * Math.sin(a)
          cur.push([ccx + cos * u - sin * v, ccy + sin * u + cos * v])
        }
      } else cur.push([ex, ey])
      x = ex
      y = ey
    } else bad(`el trazado SVG tiene una orden desconocida: "${cmd}".`)
    last = C
  }
  end(false)
}
