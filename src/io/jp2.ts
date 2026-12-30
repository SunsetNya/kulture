// JPEG 2000 (ISO 15444-1), solo leer: el de las fotos de satélite, los archivos y los másteres de cine. La imagen va en ondículas, repartida en bloques; cada bloque, bit a
// bit de los que más pesan a los que menos, con un codificador aritmético que aprende. Vale la caja .jp2 y el flujo suelto (.j2k).

type Raw = { width: number; height: number; channels: 1 | 2 | 3 | 4; bits: 8 | 16; data: Uint8Array | Uint16Array }
const short = (): never => { throw new Error("está cortado") }, odd = (what: string): never => { throw new Error(`es un JPEG 2000 ${what}, y así no se lee`) }
const up = (a: number, b: number): number => Math.ceil(a / b), down = (a: number, b: number): number => Math.floor(a / b)

/** Los estados del codificador aritmético: lo que ocupa lo improbable, a cuál se va si sale lo probable y si no, y si cambia lo que es probable. */
const MQ = Uint16Array.from([0x5601, 1, 1, 1, 0x3401, 2, 6, 0, 0x1801, 3, 9, 0, 0x0ac1, 4, 12, 0, 0x0521, 5, 29, 0, 0x0221, 38, 33, 0, 0x5601, 7, 6, 1, 0x5401, 8, 14, 0, 0x4801, 9, 14, 0, 0x3801, 10, 14, 0, 0x3001, 11, 17, 0, 0x2401, 12, 18, 0, 0x1c01, 13, 20, 0, 0x1601, 29, 21, 0, 0x5601, 15, 14, 1, 0x5401, 16, 14, 0, 0x5101, 17, 15, 0, 0x4801, 18, 16, 0, 0x3801, 19, 17, 0, 0x3401, 20, 18, 0, 0x3001, 21, 19, 0, 0x2801, 22, 19, 0, 0x2401, 23, 20, 0, 0x2201, 24, 21, 0, 0x1c01, 25, 22, 0, 0x1801, 26, 23, 0, 0x1601, 27, 24, 0, 0x1401, 28, 25, 0, 0x1201, 29, 26, 0, 0x1101, 30, 27, 0, 0x0ac1, 31, 28, 0, 0x09c1, 32, 29, 0, 0x08a1, 33, 30, 0, 0x0521, 34, 31, 0, 0x0441, 35, 32, 0, 0x02a1, 36, 33, 0, 0x0221, 37, 34, 0, 0x0141, 38, 35, 0, 0x0111, 39, 36, 0, 0x0085, 40, 37, 0, 0x0049, 41, 38, 0, 0x0025, 42, 39, 0, 0x0015, 43, 40, 0, 0x0009, 44, 41, 0, 0x0005, 45, 42, 0, 0x0001, 45, 43, 0, 0x5601, 46, 46, 0])
class Arith {
  private readonly b: Uint8Array
  private p = 0
  private c: number
  private a = 0x8000
  private left = 0
  private readonly state = new Uint8Array(19)
  private readonly likely = new Uint8Array(19)
  constructor(b: Uint8Array) {
    this.b = b
    this.reset()
    this.c = (b.length ? b[0] : 255) << 16
    this.more()
    this.c <<= 7
    this.left -= 7
  }
  reset(): void {
    this.state.fill(0)
    this.likely.fill(0)
    this.state[0] = 4
    this.state[17] = 3
    this.state[18] = 46
  }
  private more(): void {
    const { b } = this, at = (i: number): number => (i < b.length ? b[i] : 255)
    if (at(this.p) === 255) {
      if (at(this.p + 1) > 0x8f) (this.c += 0xff00), (this.left = 8)
      else (this.p++, (this.c += at(this.p) << 9), (this.left = 7))
    } else (this.p++, (this.c += at(this.p) << 8), (this.left = 8))
  }
  bit(x: number): number {
    const s = this.state[x] * 4, q = MQ[s]
    let d = this.likely[x]
    this.a -= q
    if (this.c >>> 16 < q) {
      if (this.a < q) this.state[x] = MQ[s + 1]
      else { d ^= 1; if (MQ[s + 3]) this.likely[x] ^= 1; this.state[x] = MQ[s + 2] }
      this.a = q
    } else {
      this.c -= q * 65536
      if (this.a & 0x8000) return d
      if (this.a < q) { d ^= 1; if (MQ[s + 3]) this.likely[x] ^= 1; this.state[x] = MQ[s + 2] }
      else this.state[x] = MQ[s + 1]
    }
    do {
      if (!this.left) this.more()
      this.a <<= 1
      this.c = (this.c << 1) >>> 0
      this.left--
    } while (!(this.a & 0x8000))
    return d
  }
}

type Block = { x0: number; y0: number; x1: number; y1: number; /** Ya ha salido en alguna capa. */ on: boolean; empty: number; wide: number; passes: number; parts: Uint8Array[] }
type Tree = { w: number; h: number; value: Int32Array; low: Int32Array }[]
type Precinct = { cols: number; rows: number; blocks: Block[]; seen: Tree; zeros: Tree }
type Band = { kind: number; x0: number; y0: number; x1: number; y1: number; planes: number; step: number; precincts: Precinct[] }
type Level = { x0: number; y0: number; x1: number; y1: number; ppx: number; ppy: number; cols: number; rows: number; bands: Band[] }
type Coding = { precincts: number[] | null; levels: number; cbx: number; cby: number; style: number; whole: boolean }
type Quant = { how: number; guard: number; steps: [exp: number, man: number][] }

const treeOf = (w: number, h: number): Tree => { const t: Tree = []; for (;;) { t.push({ w, h, value: new Int32Array(w * h), low: new Int32Array(w * h).fill(0) }); if (w * h <= 1) return t; (w = (w + 1) >> 1), (h = (h + 1) >> 1) } }
/** Los bits de una cabecera: tras un 255 va uno de relleno. */
class Head {
  p: number
  private readonly b: Uint8Array
  private v = 0
  private n = 0
  constructor(b: Uint8Array, p: number) {
    this.b = b
    this.p = p
  }
  bit(): number {
    if (!this.n) {
      if (this.p >= this.b.length) short()
      this.n = this.v === 255 ? 7 : 8
      this.v = this.b[this.p++]
    }
    return (this.v >> --this.n) & 1
  }
  bits(n: number): number { let v = 0; while (n--) v = v * 2 + this.bit(); return v }
  end(): number { if (this.v === 255) this.p++; return this.p }
  /** Un árbol: cada nudo lleva lo menos de los suyos. ¿Es lo de (x, y) menos que `most`? Si no, solo se sabe eso. */
  under(t: Tree, x: number, y: number, most: number): boolean {
    let low = 0
    for (let k = t.length - 1; k >= 0; k--) {
      const { w, value, low: lows } = t[k], i = (y >> k) * w + (x >> k)
      // `value`: 1 si ya se sabe
      low = Math.max(low, lows[i])
      while (!value[i] && low < most) if (this.bit()) value[i] = 1; else low++
      lows[i] = low
      if (!value[i]) return false
    }
    return t[0].low[y * t[0].w + x] < most
  }
}

export function readJP2(b: Uint8Array, most: number): Raw {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let p = 0, color = 0
  if (b[0] !== 0xff) {
    // La caja: dónde está el flujo, y qué son los colores
    let at = 0, found = -1
    const walk = (from: number, to: number): void => {
      for (at = from; at + 8 <= to && found < 0; ) {
        let size = d.getUint32(at), inner = at + 8
        const kind = String.fromCharCode(...b.subarray(at + 4, at + 8)), start = at
        if (size === 1) (size = Number(d.getBigUint64(at + 8))), (inner = at + 16)
        if (size === 0) size = to - at
        if (size < 8) return
        if (kind === "jp2h") walk(inner, start + size)
        else if (kind === "colr" && b[inner] === 1) color ||= d.getUint32(inner + 3)
        else if (kind === "pclr") odd("con paleta")
        else if (kind === "jp2c") found = inner
        at = start + size
      }
    }
    walk(0, b.length)
    if (found < 0) short()
    p = found
  }
  const u16 = (o: number): number => (o + 2 > b.length ? short() : d.getUint16(o)), u32 = (o: number): number => (o + 4 > b.length ? short() : d.getUint32(o))
  if (u16(p) !== 0xff4f || u16(p + 2) !== 0xff51) throw new Error("está dañado")
  p += 4
  const X1 = u32(p + 4), Y1 = u32(p + 8), X0 = u32(p + 12), Y0 = u32(p + 16), TW = u32(p + 20), TH = u32(p + 24), TX = u32(p + 28), TY = u32(p + 32), many = u16(p + 36), W = X1 - X0, H = Y1 - Y0
  if (!(W > 0 && H > 0 && TW > 0 && TH > 0) || many < 1 || many > 16) throw new Error("está dañado")
  if (W * H > most) throw new Error(`mide ${W} × ${H}, demasiado`)
  const comps = Array.from({ length: many }, (_, c) => { const o = p + 38 + c * 3; return { depth: (b[o] & 127) + 1, minus: b[o] > 127, sx: b[o + 1] || 1, sy: b[o + 2] || 1 } }), used = Math.min(many, 4)
  const planes = comps.slice(0, used).map((c) => ({ x0: up(X0, c.sx), y0: up(Y0, c.sy), w: up(X1, c.sx) - up(X0, c.sx), h: up(Y1, c.sy) - up(Y0, c.sy) })), out = planes.map(({ w, h }) => new Float32Array(w * h))
  p += u16(p)
  // Cómo va cada color: lo general, y lo que cambie en uno
  type How = { order: number; layers: number; mix: number; marks: number; code: Coding[]; quant: Quant[] }
  const main: How = { order: 0, layers: 1, mix: 0, marks: 0, code: [], quant: [] }
  const coding = (o: number, own: boolean): Coding => { const levels = b[o]; return { levels, cbx: (b[o + 1] & 15) + 2, cby: (b[o + 2] & 15) + 2, style: b[o + 3], whole: b[o + 4] === 1, precincts: own ? Array.from({ length: levels + 1 }, (_, i) => b[o + 5 + i]) : null } }
  const quant = (o: number, end: number): Quant => { const how = b[o] & 31, steps: [number, number][] = []; for (let i = o + 1; i < end; i += how ? 2 : 1) steps.push(how ? [b[i] >> 3, ((b[i] & 7) << 8) | b[i + 1]] : [b[i] >> 3, 0]); return { how, guard: b[o] >> 5, steps } }
  const marker = (h: How, kind: number, o: number, end: number): void => {
    const wide = many < 257 ? 1 : 2, all = Array.from({ length: many }, (_, i) => i)
    if (kind === 0xff52) { const c = coding(o + 5, !!(b[o] & 1)); Object.assign(h, { marks: b[o], order: b[o + 1], layers: u16(o + 2), mix: b[o + 4] }); h.code = all.map(() => c) }
    else if (kind === 0xff53) (h.code = [...h.code]), (h.code[b[o]] = coding(o + wide + 1, !!(b[o + wide] & 1)))
    else if (kind === 0xff5c) { const q = quant(o, end); h.quant = all.map(() => q) }
    else if (kind === 0xff5d) (h.quant = [...h.quant]), (h.quant[b[o]] = quant(o + wide, end))
    else if (kind === 0xff5f) odd("que cambia de orden a la mitad")
    else if (kind === 0xff60 || kind === 0xff61) odd("con las cabeceras aparte")
  }
  const tiles = new Map<number, { how: How; parts: Uint8Array[] }>()
  while (p + 4 <= b.length) {
    const kind = u16(p)
    if (kind === 0xffd9) break
    const end = p + 2 + u16(p + 2)
    if (kind !== 0xff90) { marker(main, kind, p + 4, end); p = end; continue }
    // Un trozo de una baldosa
    const n = u16(p + 4), size = u32(p + 6), last = size ? Math.min(b.length, p + size) : b.length
    let t = tiles.get(n), o = end
    if (!t) tiles.set(n, (t = { how: { ...main }, parts: [] }))
    while (u16(o) !== 0xff93) { const stop = o + 2 + u16(o + 2); marker(t.how, u16(o), o + 4, stop); o = stop }
    t.parts.push(b.subarray(o + 2, last))
    p = last
  }
  if (!tiles.size) short()
  const across = up(X1 - TX, TW)
  for (const [n, { how, parts }] of tiles) {
    const q = n % across, r = Math.floor(n / across), x0 = Math.max(TX + q * TW, X0), y0 = Math.max(TY + r * TH, Y0), x1 = Math.min(TX + (q + 1) * TW, X1), y1 = Math.min(TY + (r + 1) * TH, Y1)
    if (x1 <= x0 || y1 <= y0) continue
    const data = parts.length === 1 ? parts[0] : new Uint8Array(Buffer.concat(parts)), made = comps.map((c, i) => levelsOf([up(x0, c.sx), up(y0, c.sy), up(x1, c.sx), up(y1, c.sy)], how.code[i], how.quant[i], c.depth))
    packets(data, how, made, comps, [x0, y0])
    const got = made.slice(0, used).map((levels, i) => undo(levels, how.code[i]))
    if (how.mix && used > 2) unmix(got as [Float32Array, Float32Array, Float32Array], how.code[0].whole)
    got.forEach((g, i) => {
      const { x0: a, y0: c, x1: e, y1: f } = made[i].at(-1)!, { x0: px, y0: py, w } = planes[i]
      for (let y = c; y < f; y++) out[i].set(g.subarray((y - c) * (e - a), (y - c + 1) * (e - a)), (y - py) * w + a - px)
    })
  }
  if (color === 18 && used > 2) {
    // Luma y croma, con el gris en medio
    const [Y] = out
    if (planes[1].w !== planes[0].w || planes[1].h !== planes[0].h) for (const c of [1, 2]) { const s = planes[c], big = new Float32Array(planes[0].w * planes[0].h); for (let y = 0; y < planes[0].h; y++) for (let x = 0; x < planes[0].w; x++) big[y * planes[0].w + x] = out[c][Math.min(s.h - 1, Math.floor((y * s.h) / planes[0].h)) * s.w + Math.min(s.w - 1, Math.floor((x * s.w) / planes[0].w))]; out[c] = big; planes[c] = planes[0] }
    for (let i = 0; i < Y.length; i++) { const l = Y[i], u = out[1][i], v = out[2][i]; (out[0][i] = l + 1.402 * v), (out[1][i] = l - 0.344136 * u - 0.714136 * v), (out[2][i] = l + 1.772 * u) }
  }
  const k = used as Raw["channels"], deep = comps[0].depth > 8, top = deep ? 65535 : 255, px = deep ? new Uint16Array(W * H * k) : new Uint8Array(W * H * k)
  for (let c = 0; c < k; c++) {
    const { w, h } = planes[c], { depth } = comps[c], most = 2 ** depth - 1, plus = 2 ** (depth - 1), g = out[c]
    for (let y = 0, o = c; y < H; y++) for (let x = 0, row = Math.min(h - 1, Math.floor((y * h) / H)) * w; x < W; x++, o += k) { const v = g[row + (w === W ? x : Math.min(w - 1, Math.floor((x * w) / W)))] + plus; px[o] = v <= 0 ? 0 : v >= most ? top : Math.round((Math.round(v) * top) / most) }
  }
  return { width: W, height: H, channels: k, bits: deep ? 16 : 8, data: px }
}

/** Los tamaños de la imagen, de la más pequeña a la entera; y de cada uno, sus bandas repartidas en recintos y bloques. */
function levelsOf([x0, y0, x1, y1]: readonly number[], code: Coding, q: Quant, depth: number): Level[] {
  const N = code.levels
  return Array.from({ length: N + 1 }, (_, r): Level => {
    const s = 2 ** (N - r), L = { x0: up(x0, s), y0: up(y0, s), x1: up(x1, s), y1: up(y1, s) }, ppx = code.precincts ? code.precincts[r] & 15 : 15, ppy = code.precincts ? code.precincts[r] >> 4 : 15, PX = 2 ** ppx, PY = 2 ** ppy
    const cols = L.x1 > L.x0 ? up(L.x1, PX) - down(L.x0, PX) : 0, rows = L.y1 > L.y0 ? up(L.y1, PY) - down(L.y0, PY) : 0, deep = r ? N - r + 1 : N, size = 2 ** deep, half = r ? 2 ** (deep - 1) : 0
    const bands = (r ? [1, 2, 3] : [0]).map((kind): Band => {
      const ox = kind & 1 ? half : 0, oy = kind & 2 ? half : 0, B = { x0: up(x0 - ox, size), y0: up(y0 - oy, size), x1: up(x1 - ox, size), y1: up(y1 - oy, size) }, i = r ? 3 * (r - 1) + kind : 0
      const [exp, man] = q.how === 1 ? [q.steps[0][0] - (r ? r - 1 : 0), q.steps[0][1]] : q.steps[i] ?? short(), gain = kind === 0 ? 0 : kind === 3 ? 2 : 1, sx = PX / (r ? 2 : 1), sy = PY / (r ? 2 : 1), cx = Math.min(2 ** code.cbx, sx), cy = Math.min(2 ** code.cby, sy)
      const precincts = Array.from({ length: cols * rows }, (_, n): Precinct => {
        const ax = Math.max(B.x0, (down(L.x0, PX) + (n % cols)) * sx), ay = Math.max(B.y0, (down(L.y0, PY) + Math.floor(n / cols)) * sy), bx = Math.min(B.x1, (down(L.x0, PX) + (n % cols) + 1) * sx), by = Math.min(B.y1, (down(L.y0, PY) + Math.floor(n / cols) + 1) * sy)
        if (bx <= ax || by <= ay) return { cols: 0, rows: 0, blocks: [], seen: [], zeros: [] }
        const c0 = down(ax, cx), r0 = down(ay, cy), nc = up(bx, cx) - c0, nr = up(by, cy) - r0
        return { cols: nc, rows: nr, seen: treeOf(nc, nr), zeros: treeOf(nc, nr), blocks: Array.from({ length: nc * nr }, (_, j): Block => { const u = c0 + (j % nc), v = r0 + Math.floor(j / nc); return { x0: Math.max(ax, u * cx), y0: Math.max(ay, v * cy), x1: Math.min(bx, (u + 1) * cx), y1: Math.min(by, (v + 1) * cy), on: false, empty: 0, wide: 3, passes: 0, parts: [] } }) }
      })
      return { kind, ...B, planes: q.guard + exp - 1, step: code.whole ? 1 : 2 ** (depth + gain - exp) * (1 + man / 2048), precincts }
    })
    return { ...L, ppx, ppy, cols, rows, bands }
  })
}

/** Reparte los bytes entre los bloques, por el orden en que vengan. */
function packets(b: Uint8Array, how: { order: number; layers: number; marks: number; code: Coding[] }, comps: Level[][], sizes: readonly { sx: number; sy: number }[], [x0, y0]: readonly number[]): void {
  let p = 0
  const top = Math.max(...comps.map((l) => l.length)), one = (l: number, r: number, c: number, n: number): void => {
    const level = comps[c][r]
    if (!level || n >= level.cols * level.rows || p >= b.length) return
    if (how.marks & 2 && b[p] === 0xff && b[p + 1] === 0x91) p += 6
    const h = new Head(b, p), due: [Block, number][] = []
    if (h.bit()) for (const band of level.bands) {
      const { blocks, cols, seen, zeros } = band.precincts[n]
      blocks.forEach((k, i) => {
        const x = i % cols, y = Math.floor(i / cols)
        if (k.on ? !h.bit() : !h.under(seen, x, y, l + 1)) return
        if (!k.on) {
          k.on = true
          while (!h.under(zeros, x, y, k.empty + 1)) k.empty++
        }
        let passes = 1
        if (h.bit()) { passes = 2; if (h.bit()) { const a = h.bits(2); passes = 3 + a; if (a === 3) { const e = h.bits(5); passes = 6 + e; if (e === 31) passes = 37 + h.bits(7) } } }
        while (h.bit()) k.wide++
        due.push([k, h.bits(k.wide + (31 - Math.clz32(passes)))])
        k.passes += passes
      })
    }
    p = h.end()
    if (how.marks & 4 && b[p] === 0xff && b[p + 1] === 0x92) p += 2
    for (const [k, size] of due) { k.parts.push(b.subarray(p, p + size)); p += size }
  }
  const each = (n: number, f: (i: number) => void): void => { for (let i = 0; i < n; i++) f(i) }, all = (r: number, c: number): number => (comps[c][r] ? comps[c][r].cols * comps[c][r].rows : 0)
  /** Los recintos que empiezan en cada sitio, de arriba abajo y de izquierda a derecha. */
  const places = (cs: readonly number[], rs: readonly number[]): { x: number; y: number; r: number; c: number; n: number }[] => {
    const list: { x: number; y: number; r: number; c: number; n: number }[] = []
    for (const c of cs) for (const r of rs) {
      const L = comps[c][r]
      if (!L) continue
      const s = 2 ** (comps[c].length - 1 - r)
      each(L.cols * L.rows, (n) => { const u = (down(L.x0, 2 ** L.ppx) + (n % L.cols)) * 2 ** L.ppx * s * sizes[c].sx, v = (down(L.y0, 2 ** L.ppy) + Math.floor(n / L.cols)) * 2 ** L.ppy * s * sizes[c].sy; list.push({ x: Math.max(x0, u), y: Math.max(y0, v), r, c, n }) })
    }
    return list
  }
  const C = comps.map((_, i) => i), R = Array.from({ length: top }, (_, i) => i), put = (list: { r: number; c: number; n: number }[]): void => { for (const { r, c, n } of list) each(how.layers, (l) => one(l, r, c, n)) }
  if (how.order === 0) each(how.layers, (l) => each(top, (r) => C.forEach((c) => each(all(r, c), (n) => one(l, r, c, n)))))
  else if (how.order === 1) each(top, (r) => each(how.layers, (l) => C.forEach((c) => each(all(r, c), (n) => one(l, r, c, n)))))
  else if (how.order === 2) for (const r of R) put(places(C, [r]).sort((a, b) => a.y - b.y || a.x - b.x || a.c - b.c || a.n - b.n))
  else if (how.order === 3) put(places(C, R).sort((a, b) => a.y - b.y || a.x - b.x || a.c - b.c || a.r - b.r || a.n - b.n))
  else for (const c of C) put(places([c], R).sort((a, b) => a.y - b.y || a.x - b.x || a.r - b.r || a.n - b.n))
}

/** Un bloque: los números de una banda, en `out` (`w` de ancho, desde `o`). */
function unpack(k: Block, band: Band, style: number, whole: boolean, out: Float32Array, o0: number, W: number): void {
  if (style & ~(2 | 8 | 32)) odd("de los que saltan la aritmética")
  const w = k.x1 - k.x0, h = k.y1 - k.y0, S = w + 2, a = new Arith(k.parts.length === 1 ? k.parts[0] : new Uint8Array(Buffer.concat(k.parts))), size = new Int32Array(w * h), own = style & 8
  // Con un borde alrededor: 1, ya se ve; 2, es negativo; 4, ya se ha afinado; 8, visto en esta vuelta
  const m = new Uint8Array(S * (h + 2)), kind = band.kind
  /** De los ocho de alrededor, cuántos se ven. Con `own`, los de la tira de abajo no cuentan. */
  const around = (i: number, last: boolean): number => {
    const v = (last ? 0 : m[i + S] & 1) + (m[i - S] & 1), s = (m[i - 1] & 1) + (m[i + 1] & 1), d = (m[i - S - 1] & 1) + (m[i - S + 1] & 1) + (last ? 0 : (m[i + S - 1] & 1) + (m[i + S + 1] & 1)), [H, V] = kind === 1 ? [v, s] : [s, v]
    if (kind === 3) { const n = s + v; return d >= 3 ? 8 : d === 2 ? (n ? 7 : 6) : d === 1 ? 3 + Math.min(2, n) : Math.min(2, n) }
    return H === 2 ? 8 : H === 1 ? (V ? 7 : d ? 6 : 5) : V ? 2 + V : Math.min(2, d)
  }
  const sideOf = (f: number): number => (f & 1 ? (f & 2 ? -1 : 1) : 0), hold = (v: number): number => (v > 1 ? 1 : v < -1 ? -1 : v)
  const sign = (i: number, last: boolean): number => { const H = hold(sideOf(m[i - 1]) + sideOf(m[i + 1])), V = hold(sideOf(m[i - S]) + (last ? 0 : sideOf(m[i + S]))), t = H * 3 + V, n = Math.abs(t); return a.bit(n === 4 ? 13 : n === 3 ? 12 : n === 2 ? 11 : n === 1 ? 10 : 9) ^ (t < 0 ? 1 : 0) }
  let plane = band.planes - k.empty - 1
  for (let n = 0, turn = 2; n < k.passes && plane >= 0; n++) {
    const one = 2 * 2 ** plane, half = one / 2, show = (i: number, j: number, last: boolean): void => { m[i] |= 1 | (sign(i, last) << 1); size[j] = one + half }
    for (let y0 = 0; y0 < h; y0 += 4) for (let x = 0; x < w; x++) {
      const end = Math.min(h, y0 + 4)
      let y = y0
      if (turn === 2 && end - y0 === 4) {
        // Los cuatro de una columna, sin nada alrededor: un solo bit dice si sigue así
        let quiet = true
        for (let v = y0; v < end && quiet; v++) { const i = (v + 1) * S + x + 1; if (m[i] & 9 || around(i, !!own && v === end - 1)) quiet = false }
        if (quiet) {
          if (!a.bit(17)) continue
          y = y0 + (a.bit(18) << 1)
          y += a.bit(18)
          show((y + 1) * S + x + 1, y * w + x, !!own && y === end - 1)
          y++
        }
      }
      for (; y < end; y++) {
        const i = (y + 1) * S + x + 1, j = y * w + x, last = !!own && y === end - 1, f = m[i]
        if (turn === 0) {
          if (f & 1) continue
          const c = around(i, last)
          if (!c) continue
          m[i] |= 8
          if (a.bit(c)) show(i, j, last)
        } else if (turn === 1) {
          if (!(f & 1) || f & 8) continue
          size[j] += a.bit(f & 4 ? 16 : around(i, last) ? 15 : 14) ? half : -half
          m[i] |= 4
        } else if (!(f & 9) && a.bit(around(i, last))) show(i, j, last)
      }
    }
    if (turn === 2) {
      if (style & 32) for (let i = 0; i < 4; i++) a.bit(18)
      for (let i = 0; i < m.length; i++) m[i] &= 7
      plane--
    }
    if (style & 2) a.reset()
    turn = (turn + 1) % 3
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = size[y * w + x]; if (v) { const s = whole ? Math.floor(v / 2) : (v / 2) * band.step; out[o0 + y * W + x] = m[(y + 1) * S + x + 1] & 2 ? -s : s } }
}

/** De las bandas a la imagen: de la más pequeña hacia arriba. */
function undo(levels: Level[], code: Coding): Float32Array {
  let img = new Float32Array(0)
  levels.forEach((L, r) => {
    const W = L.x1 - L.x0, H = L.y1 - L.y0, next = new Float32Array(W * H), parts = L.bands.map((b) => { const w = b.x1 - b.x0, d = new Float32Array(Math.max(0, w * (b.y1 - b.y0))); for (const q of b.precincts) for (const k of q.blocks) if (k.passes) unpack(k, b, code.style, code.whole, d, (k.y0 - b.y0) * w + k.x0 - b.x0, w); return { d, w } })
    if (!r) return void (img = parts[0].d)
    const low = levels[r - 1], lw = low.x1 - low.x0
    // Cada banda, en su sitio: pares e impares, contando desde el origen de todo
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const X = x + L.x0, Y = y + L.y0, kind = (X & 1) | ((Y & 1) << 1), b = kind ? L.bands[kind - 1] : null
      next[y * W + x] = b ? parts[kind - 1].d[((Y >> 1) - b.y0) * parts[kind - 1].w + (X >> 1) - b.x0] : img[((Y >> 1) - low.y0) * lw + (X >> 1) - low.x0]
    }
    const line = new Float32Array(Math.max(W, H) + 8)
    for (let y = 0; y < H; y++) { for (let x = 0; x < W; x++) line[x + 4] = next[y * W + x]; lift(line, W, L.x0 & 1, code.whole); for (let x = 0; x < W; x++) next[y * W + x] = line[x + 4] }
    for (let x = 0; x < W; x++) { for (let y = 0; y < H; y++) line[y + 4] = next[y * W + x]; lift(line, H, L.y0 & 1, code.whole); for (let y = 0; y < H; y++) next[y * W + x] = line[y + 4] }
    img = next
  })
  return img
}
/** Una fila o una columna, con cuatro de margen: se deshace la ondícula. `from`: 1 si el primero es de los altos. */
function lift(v: Float32Array, n: number, from: number, whole: boolean): void {
  if (n === 1) { if (from) v[4] /= 2; return }
  const mirror = (): void => { for (let i = 1; i <= 4; i++) { const a = i % (2 * n - 2), z = (n - 1 + i) % (2 * n - 2); (v[4 - i] = v[4 + (a < n ? a : 2 * n - 2 - a)]), (v[3 + n + i] = v[4 + (z < n ? z : 2 * n - 2 - z)]) } }, even = 4 + from, uneven = 5 - from
  if (whole) {
    mirror()
    for (let i = even - 2; i < n + 5; i += 2) if (i > 0) v[i] -= Math.floor((v[i - 1] + v[i + 1] + 2) / 4)
    for (let i = uneven; i < n + 4; i += 2) v[i] += Math.floor((v[i - 1] + v[i + 1]) / 2)
    return
  }
  const K = 1.230174104914001
  for (let i = 0; i < n; i++) v[i + 4] *= ((i + from) & 1) ? 1 / K : K
  for (const [at, by] of [[even, 0.443506852043971], [uneven, 0.882911075530934], [even, -0.052980118572961], [uneven, -1.586134342059924]] as const) {
    mirror()
    for (let i = at; i < n + 4; i += 2) v[i] -= by * (v[i - 1] + v[i + 1])
  }
}
function unmix([a, b, c]: [Float32Array, Float32Array, Float32Array], whole: boolean): void {
  for (let i = 0; i < a.length; i++) {
    const y = a[i], u = b[i], v = c[i]
    if (whole) { const g = y - Math.floor((u + v) / 4); (a[i] = v + g), (b[i] = g), (c[i] = u + g) }
    else (a[i] = y + 1.402 * v), (b[i] = y - 0.344136 * u - 0.714136 * v), (c[i] = y + 1.772 * u)
  }
}
