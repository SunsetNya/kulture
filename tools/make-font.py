# Genera src/look/font-data.ts: los glifos de la letra que usa el renderizador de Kulture para rotular
# las imágenes (nombres de objetos, vistas, escalas). Usa la fuente por defecto de Pillow (Aileron, CC0),
# así que no depende de ninguna fuente del sistema. Esa fuente solo trae ASCII y poco más: las letras con acento, la eñe
# y los signos que faltan se componen aquí con sus propias letras. Uso: python tools/make-font.py
import base64, json, math
from PIL import Image, ImageChops, ImageDraw, ImageFont

SIZE, FINE = 15, 8  # FINE: los trazos añadidos se dibujan a ocho veces su tamaño y se reducen, para que el borde sea suave
font = ImageFont.load_default(size=SIZE)
ascent, descent = font.getmetrics()
height = ascent + descent


def letter(ch):
    w = max(1, round(font.getlength(ch)))
    img = Image.new("L", (w + 2, height), 0)
    ImageDraw.Draw(img).text((1, 0), ch, fill=255, font=font)
    return img


def strokes(w, lines, dots=(), thick=1.25):
    """Trazos (listas de puntos en píxeles) y puntos redondos sobre un lienzo de w × height."""
    img = Image.new("L", (w * FINE, height * FINE), 0)
    d = ImageDraw.Draw(img)
    for pts in lines:
        d.line([(x * FINE, y * FINE) for x, y in pts], fill=255, width=round(thick * FINE), joint="curve")
        for x, y in (pts[0], pts[-1]):
            r = thick * FINE / 2
            d.ellipse([x * FINE - r, y * FINE - r, x * FINE + r, y * FINE + r], fill=255)
    for x, y, r in dots:
        d.ellipse([(x - r) * FINE, (y - r) * FINE, (x + r) * FINE, (y + r) * FINE], fill=255)
    return img.resize((w, height), Image.BOX)


wave = lambda x, y, w, h: [(x + w * i / 12, y - h * math.sin(i / 12 * 2 * math.pi)) for i in range(13)]


def accented(base, mark):
    img = letter(base)
    if base == "i":  # la i pierde su punto: ahí va el acento
        img.paste(0, (0, 0, img.width, 6))
    box = img.getbbox()
    x, top = (box[0] + box[2]) / 2, box[1]
    if mark == "´":
        extra = strokes(img.width, [[(x - 0.7, top - 1.4), (x + 1.1, top - 3.4)]])
    elif mark == "~":
        extra = strokes(img.width, [wave(x - 2.4, top - 2.1, 4.8, 0.75)], thick=1.1)
    else:
        extra = strokes(img.width, [], [(x - 1.6, top - 2.1, 0.85), (x + 1.6, top - 2.1, 0.85)])
    return ImageChops.lighter(img, extra)


def upside(ch):
    """¿ y ¡: el signo de cierre, girado y bajado para que cuelgue de la línea como en imprenta."""
    img = letter(ch)
    l, t, r, b = img.getbbox()
    out = Image.new("L", img.size, 0)
    out.paste(img.crop((l, t, r, b)).rotate(180), (img.width - r, min(height - (b - t), t + 3)))
    return out


MID = 10.6  # altura del centro de las minúsculas
drawn = {
    "×": strokes(10, [[(2.4, MID - 2.6), (7.6, MID + 2.6)], [(7.6, MID - 2.6), (2.4, MID + 2.6)]]),
    "≈": strokes(11, [wave(2.2, MID - 1.7, 6.6, 0.9), wave(2.2, MID + 1.5, 6.6, 0.9)]),
    "→": strokes(15, [[(1.8, MID), (12.8, MID)], [(9.4, MID - 3.1), (12.8, MID), (9.4, MID + 3.1)]]),
    "¿": upside("?"),
    "¡": upside("!"),
}
glyphs = {ch: letter(ch) for ch in "".join(chr(c) for c in range(32, 127)) + "°·±"}
for base in "aeiouAEIOU":
    glyphs["áéíóúÁÉÍÓÚ"["aeiouAEIOU".index(base)]] = accented(base, "´")
glyphs |= {"ñ": accented("n", "~"), "Ñ": accented("N", "~"), "ü": accented("u", "¨"), "Ü": accented("U", "¨"), **drawn}


def pack(img):
    # 4 bits de alfa por píxel bastan para un borde suave
    data = bytes(p >> 4 for p in img.tobytes())
    return base64.b64encode(bytes((data[i] << 4) | (data[i + 1] if i + 1 < len(data) else 0) for i in range(0, len(data), 2))).decode()


# Dos letras con el mismo dibujo son letras que la fuente no tiene
packed = {ch: {"w": g.width, "a": pack(g)} for ch, g in glyphs.items()}
seen = {}
for ch, g in packed.items():
    if g["a"] in seen:
        raise SystemExit(f"«{ch}» sale igual que «{seen[g['a']]}»: la fuente no la trae")
    seen[g["a"]] = ch
out = "// Generado por tools/make-font.py (fuente Aileron, CC0). No editar a mano.\n"
out += f"export const FONT_HEIGHT = {height}\nexport const FONT_ASCENT = {ascent}\n"
out += "export const FONT_GLYPHS: Record<string, { w: number; a: string }> = " + json.dumps(packed, ensure_ascii=False) + "\n"
open("src/look/font-data.ts", "w", encoding="utf-8", newline="\n").write(out)
print(len(packed), "glifos, alto", height, "bytes", len(out))
