import sys, os
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
font_path, B = sys.argv[1], sys.argv[2]
f = instantiateVariableFont(TTFont(font_path), {"wght": 700})
gs = f.getGlyphSet(); cmap = f.getBestCmap(); upm = f['head'].unitsPerEm
size, track = 30, -0.6
scale = size / upm
def run(text, x0, y0):
    out = []; x = x0
    for ch in text:
        g = cmap[ord(ch)]; pen = SVGPathPen(gs)
        tp = TransformPen(pen, (scale, 0, 0, -scale, x, y0)); gs[g].draw(tp)
        d = pen.getCommands()
        if d: out.append(d)
        x += gs[g].width * scale + track
    return ' '.join(out), x
p1, x = run("Brownout", 60, 37)
x += f['hmtx']['space'][0] * scale + track
p2, x2 = run("CI", x, 37)
W = round(x2 + 4)
print('width', W)
from importlib.machinery import SourceFileLoader
X = 'xmlns="http://www.w3.org/2000/svg"'
def plug(ink, cord):
    return (f'<rect x="14" y="3" width="6" height="11" fill="{ink}"/><rect x="28" y="3" width="6" height="11" fill="{ink}"/>'
            f'<rect x="8" y="13" width="32" height="19" rx="4" fill="{ink}"/><path d="M16 32H32L28.5 38H19.5Z" fill="{ink}"/>'
            f'<path d="M21 38H27V40C27 43.5 30 45 33 45H44V48H33C27.5 48 24 46 24 41.5C24 46 20.5 48 15 48H4V45H15C18 45 21 43.5 21 40Z" fill="{cord}"/>')
def logo(ink, cord, ci):
    return (f'<svg {X} viewBox="0 0 {W} 52" role="img" aria-label="Brownout CI"><g transform="translate(2 2)">{plug(ink, cord)}</g>'
            f'<path d="{p1}" fill="{ink}"/><path d="{p2}" fill="{ci}"/></svg>\n')
for name, args in {'logo.svg': ('#0f0d0b', '#b14420', '#b14420'), 'logo-on-ink.svg': ('#eae7e2', '#df784e', '#df784e'),
                   'logo-mono.svg': ('currentColor', 'currentColor', 'currentColor')}.items():
    open(os.path.join(B, name), 'w', encoding='utf-8').write(logo(*args))
