// Las fotos que solo sabe abrir el sistema: AVIF y HEIC (las del móvil) van comprimidas como un vídeo moderno, y descomprimirlas aquí serían miles de líneas.
// Windows trae con qué (el mismo lector que usa su visor de fotos), y tarda uno o dos segundos en arrancar: de cada foto se hace una vez. Una con algún lado
// impar la devuelve corrida un punto.

import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Image } from "./image.ts"

const SCRIPT = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationCore
$d=[System.Windows.Media.Imaging.BitmapDecoder]::Create([Uri]$env:KULTURE_FROM,'PreservePixelFormat','OnLoad')
$f=New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($d.Frames[0],[System.Windows.Media.PixelFormats]::Bgra32,$null,0)
$w=$f.PixelWidth;$h=$f.PixelHeight;$b=New-Object byte[] ($w*$h*4)
$f.CopyPixels($b,$w*4,0)
[IO.File]::WriteAllBytes($env:KULTURE_TO,$b)
"$w $h"`

/** ¿Dice que su color va en BT.601? (la caja `colr` de tipo `nclx`: primarios, curva y matriz) */
function old(b: Uint8Array): boolean {
  const at = Buffer.from(b.buffer, b.byteOffset, Math.min(b.length, 1 << 16)).indexOf("colrnclx", 0, "latin1")
  return at > 0 && b[8] === 0x61 && b[9] === 0x76 && [5, 6].includes((b[at + 12] << 8) | b[at + 13])
}

export function readForeign(b: Uint8Array): Image {
  const no = (why: string): never => { throw new Error(`es AVIF o HEIC, y ${why}`) }
  if (process.platform !== "win32") return no("esas solo las sabe abrir Windows")
  const dir = mkdtempSync(join(tmpdir(), "kulture-foto-")), from = join(dir, "foto.avif"), to = join(dir, "foto.bin")
  try {
    writeFileSync(from, b)
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { env: { ...process.env, KULTURE_FROM: from, KULTURE_TO: to }, encoding: "utf8", windowsHide: true, timeout: 60_000 }), size = /(\d+) (\d+)\s*$/.exec(r.stdout ?? "")
    if (r.status !== 0 || !size) return no("este Windows no la abre (le hacen falta las extensiones de imagen AV1 o HEIF, que son gratis en su tienda)")
    const width = Number(size[1]), height = Number(size[2]), px = readFileSync(to), alpha = px.some((v, i) => (i & 3) === 3 && v < 255), k = alpha ? 4 : 3, data = new Uint8Array(width * height * k)
    for (let i = 0, a = 0, o = 0; i < width * height; i++, a += 4, o += k) { (data[o] = px[a + 2]), (data[o + 1] = px[a + 1]), (data[o + 2] = px[a]); if (alpha) data[o + 3] = px[a + 3] }
    if (old(b)) {
      // Windows la abre como si el color fuera de la tele de ahora (BT.709), y muchas lo llevan a la antigua (BT.601): se deshace y se vuelve a hacer
      const clip = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v))
      for (let o = 0; o < data.length; o += k) {
        const y = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2], cb = (data[o + 2] - y) / 1.8556, cr = (data[o] - y) / 1.5748
        data[o] = clip(y + 1.402 * cr)
        data[o + 1] = clip(y - 0.344136 * cb - 0.714136 * cr)
        data[o + 2] = clip(y + 1.772 * cb)
      }
    }
    return { width, height, channels: k as 3 | 4, bits: 8, data }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
