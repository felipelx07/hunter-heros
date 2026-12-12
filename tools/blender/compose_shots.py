"""Monta contact sheets das capturas de campeao e mede luminancia/crop.

    python compose_shots.py <dir> <out-prefix>
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

src = Path(sys.argv[1])
out = Path(sys.argv[2])
out.parent.mkdir(parents=True, exist_ok=True)


def sheet(files, cols, label=True, scale=.5, bg=(18, 18, 22)):
    ims = [Image.open(f).convert('RGB') for f in files]
    w, h = ims[0].size
    tw, th = int(w * scale), int(h * scale)
    ims = [im.resize((tw, th)) for im in ims]
    rows = (len(ims) + cols - 1) // cols
    canvas = Image.new('RGB', (tw * cols, th * rows), bg)
    for i, im in enumerate(ims):
        canvas.paste(im, ((i % cols) * tw, (i // cols) * th))
        if label:
            ImageDraw.Draw(canvas).text(((i % cols) * tw + 6, (i // cols) * th + 4),
                                        Path(files[i]).stem.split('_')[-2:][0] if len(Path(files[i]).stem) > 3
                                        else Path(files[i]).stem, fill=(255, 240, 120))
    return canvas


def luma(path, box=(.18, .18, .82, .82)):
    im = Image.open(path).convert('RGB')
    w, h = im.size
    crop = im.crop((int(w * box[0]), int(h * box[1]), int(w * box[2]), int(h * box[3])))
    px = list(crop.getdata())
    return sum(.2126 * r + .7152 * g + .0722 * b for r, g, b in px) / len(px)


group = {}
for f in sorted(src.glob('Walk_f*_side.png')):
    group.setdefault('walk', []).append(f)
for f in sorted(src.glob('Run_f*_side.png')):
    group.setdefault('run', []).append(f)
for f in sorted(src.glob('*_walk.png')):
    group.setdefault('classes_walk', []).append(f)
for f in sorted(src.glob('*_run.png')):
    group.setdefault('classes_run', []).append(f)

for name, files in group.items():
    if not files:
        continue
    cols = 4 if len(files) >= 4 else len(files)
    canvas = sheet(files, cols)
    target = out.parent / f'{out.name}-{name}.png'
    canvas.save(target)
    print(target, canvas.size, 'luma', round(luma(target), 1))
