"""subset-fonts.mjs から呼び出し、画面用の書体と共有リンクの部名を切り出す。"""
import base64
import io
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem
from fontTools.ttLib.tables._g_l_y_f import flagOnCurve


def compact_curves(font, tolerance):
    # TrueType は連続した制御点の中点を補う。そこから各軸で許容差以内の点を省く。
    for name in font.getGlyphOrder():
        glyph = font['glyf'][name]
        if glyph.numberOfContours < 1:
            continue
        xy, flags = glyph.coordinates, glyph.flags
        xy.toInt()
        keep = []
        start = 0
        for j, end in enumerate(glyph.endPtsOfContours):
            first = len(keep)
            for i in range(start, end + 1):
                a = i - 1 if i > start else end
                b = i + 1 if i < end else start
                if flags[i] & flagOnCurve:
                    if flags[a] & flagOnCurve and xy[i] == xy[a]:
                        continue
                    if not (flags[a] | flags[b]) & flagOnCurve:
                        x, y = xy[i]
                        u, v = xy[a]
                        w, z = xy[b]
                        if max(abs(2 * x - u - w), abs(2 * y - v - z)) <= 2 * tolerance:
                            continue
                keep.append(i)
            if len(keep) - first < 3:
                keep[first:] = range(start, end + 1)
            glyph.endPtsOfContours[j] = len(keep) - 1
            start = end + 1
        glyph.coordinates = type(xy)(xy[i] for i in keep)
        glyph.flags = bytearray(flags[i] for i in keep)


def cut(src, text, shared=False, body=False):
    font = TTFont(src, recalcTimestamp=False)
    options = subset.Options()
    # OFL の著作権表示、ライセンスとその URL を小さいファイルにも残す。
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.hinting = False
    if not shared:
        # 横書きの字間調整だけを使う。縦書き・分数用の別字形は配らない。
        options.layout_features = ['kern']
        options.drop_tables += ['vhea', 'vmtx']
    sub = subset.Subsetter(options=options)
    sub.populate(text=text)
    sub.subset(font)
    if not shared:
        scale_upem(font, 128 if body else 160)
        if body:
            compact_curves(font, 1)
    font.flavor = 'woff2'
    out = io.BytesIO()
    font.save(out)
    out.seek(0)
    cmap = TTFont(out).getBestCmap()
    missing = [c for c in text if ord(c) not in cmap]
    if missing:
        raise ValueError(f'{text} に無い文字 {missing}')
    return out.getvalue()


src, dest, text = sys.argv[1:]
# 投稿の見出しは、配信する本文用の書体から字を絞るだけ。輪郭を再度丸めない。
shared = dest.endswith(('kurenaido-cover.woff2', 'klee-post.woff2'))
body = cut(src, text, shared=shared, body=Path(dest).name == 'klee.woff2')
Path(dest).write_bytes(body)
names = json.load(sys.stdin)
if names:
    # 全部の部名と定型文の字に絞ってから、共有する1部ずつの表紙用に分ける。
    font = TTFont(io.BytesIO(cut(src, text + ''.join(names), True)), recalcTimestamp=False)
    font.flavor = None
    raw = io.BytesIO()
    font.save(raw)
    parts = {
        'chars': text,
        'miss': base64.b64encode(body).decode(),
        'clubs': {
            name: base64.b64encode(cut(io.BytesIO(raw.getvalue()), text + name, True)).decode()
            for name in names
        },
    }
    Path('src/club-fonts.json').write_text(json.dumps(parts, ensure_ascii=False, indent=2) + '\n')
