"""subset-fonts.mjs から呼び出し、画面用の書体と共有リンクの部名を切り出す。"""
import base64
import io
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem


def cut(src, text, cover=False):
    font = TTFont(src, recalcTimestamp=False)
    options = subset.Options()
    # OFL の著作権表示、ライセンスとその URL を小さいファイルにも残す。
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.hinting = False
    if not cover:
        # 横書きの字間調整だけを使う。縦書き・分数用の別字形は配らない。
        options.layout_features = ['kern']
        options.drop_tables += ['vhea', 'vmtx']
    sub = subset.Subsetter(options=options)
    sub.populate(text=text)
    sub.subset(font)
    if not cover:
        # 本文は1emを160分割する。24pxの質問で座標の丸め幅は片側最大0.075px。
        scale_upem(font, 160)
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
body = cut(src, text, dest.endswith('-cover.woff2'))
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
