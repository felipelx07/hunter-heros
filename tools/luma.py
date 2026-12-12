#!/usr/bin/env python
"""luma.py — luminância central de uma captura (mesmo método da tarefa 07).

A especificação mede o crop 18–82% da tela (sem HUD) com `ImageStat`:
RGB médio e luminância (0,299 R + 0,587 G + 0,114 B, ou seja Rec.601 como o
`convert('L')` do Pillow usa).

Uso:
  python v2/tools/luma.py harness/reports/05-depois.png harness/reports/07-depois.png
  python v2/tools/luma.py --json harness/reports/07-luma.json img1.png img2.png
  python v2/tools/luma.py --region 0.18,0.18,0.82,0.82 --center 200 img.png   # recorte extra

Saída: uma linha por arquivo com RGB médio, luminância média e o desvio (contraste).
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageFilter, ImageStat


def measure(path, box_frac=(0.18, 0.18, 0.82, 0.82), center_px=0, edge_box=None):
    img = Image.open(path).convert("RGB")
    w, h = img.size
    l, t, r, b = box_frac
    box = (int(w * l), int(h * t), int(w * r), int(h * b))
    crop = img.crop(box)
    stat = ImageStat.Stat(crop)
    rgb = [round(v, 1) for v in stat.mean]
    gray = crop.convert("L")
    gstat = ImageStat.Stat(gray)
    out = {
        "file": str(path),
        "size": [w, h],
        "crop": [box[0], box[1], box[2] - box[0], box[3] - box[1]],
        "rgb": rgb,
        # luminância perceptual média — o mesmo número que a tarefa cita (57,1 / 34,7)
        "luma": round(gstat.mean[0], 1),
        "lumaStd": round(gstat.stddev[0], 1),
        "p10": gray.histogram() and _pct(gray, 10),
        "p50": _pct(gray, 50),
        "p90": _pct(gray, 90),
    }
    if center_px:
        hw = center_px // 2
        cx, cy = w // 2, int(h * 0.5)
        ccrop = gray.crop((cx - hw, cy - hw, cx + hw, cy + hw))
        out["center"] = {
            "box": [cx - hw, cy - hw, center_px, center_px],
            "luma": round(ImageStat.Stat(ccrop).mean[0], 1),
            "std": round(ImageStat.Stat(ccrop).stddev[0], 1),
        }
    if edge_box:
        # Energia de borda local no campeão: média da magnitude do gradiente
        # (|-1 0 1| em x e y, clampado) numa caixa em volta dele. É a mesma ideia
        # do número que a tarefa 05 reportou (7,8 → 10,5); comparação antes/depois
        # só vale com a MESMA caixa.
        bw = int(w * edge_box[0] / 2)
        bh = int(h * edge_box[1] / 2)
        cx, cy = int(w * edge_box[2]), int(h * edge_box[3])
        ecrop = gray.crop((cx - bw, cy - bh, cx + bw, cy + bh))
        sobel = ecrop.filter(ImageFilter.FIND_EDGES)
        sstat = ImageStat.Stat(sobel)
        out["edge"] = {
            "box": [cx - bw, cy - bh, bw * 2, bh * 2],
            "edgeEnergy": round(sstat.mean[0], 2),
            "luma": round(ImageStat.Stat(ecrop).mean[0], 1),
            "p95": _pct(ecrop, 95),
        }
    return out


def _pct(gray, p):
    hist = gray.histogram()
    total = sum(hist)
    if not total:
        return 0
    target = total * p / 100.0
    acc = 0
    for value, count in enumerate(hist):
        acc += count
        if acc >= target:
            return value
    return 255


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("images", nargs="+")
    ap.add_argument("--json", default=None)
    ap.add_argument("--region", default="0.18,0.18,0.82,0.82",
                    help="crop em fração da tela: l,t,r,b")
    ap.add_argument("--center", type=int, default=0,
                    help="px do recorte quadrado em volta do campeão (centro da tela)")
    ap.add_argument("--edge", action="store_true",
                    help="energia de borda na caixa do campeão (default 0.16x0.30 em 0.5,0.5)")
    args = ap.parse_args(argv)

    box = tuple(float(v) for v in args.region.split(","))
    rows = []
    for p in args.images:
        if not Path(p).exists():
            print(f"! arquivo não existe: {p}", file=sys.stderr)
            continue
        row = measure(p, box, args.center, (0.16, 0.30, 0.5, 0.5) if args.edge else None)
        rows.append(row)
        print(f"{Path(p).name:<24} rgb={row['rgb']} luma={row['luma']:.1f} "
              f"(std {row['lumaStd']:.1f}, p10 {row['p10']}, p50 {row['p50']}, p90 {row['p90']})"
              + (f" centro={row['center']['luma']:.1f}" if "center" in row else "")
              + (f" borda={row['edge']['edgeEnergy']:.2f} (caixa {row['edge']['luma']:.1f})" if "edge" in row else ""))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(rows, indent=2), encoding="utf-8")
        print(f"json: {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
