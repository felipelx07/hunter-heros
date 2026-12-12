#!/usr/bin/env python
"""border.py — "razão de borda" do campeão: o número de leitura da tarefa 08.

  razão de borda = p90( luma na caixa do corpo ) / mediana( luma na coroa de chão )

  * caixa do corpo = bbox do jogador projetada para pixels por `tools/art2-probe.mjs`
    (não é crop chumbado: acompanha o enquadramento).
  * coroa de chão = a moldura de `pad` px em volta da caixa, MAS só nas linhas onde a
    silhueta encosta no piso: os últimos 26% da altura (pés) mais `pad` px abaixo. A
    moldura em volta do peito/ombro pega mata, cerca e céu (a câmera é 35° de cima,
    mas 23 px de tela ao lado do ombro são ~1 m de mundo atrás do corpo) — medi-la
    inflava o número com o que não encosta no personagem. É a faixa onde o anel agia.
  * p90 da caixa = o realce mais claro do corpo (fita de rim/albedo); mediana da coroa
    = o valor do chão que a silhueta encosta.

Por que p90/mediana: a leitura de um personagem é feita na borda — o realce da
silhueta contra o valor do chão que a encosta. A média da caixa dilui o corpo no chão
visível dentro dela; p10 da coroa é um único pixel escuro e não representa a faixa.

Uso:
  python v2/tools/border.py --png 08-sem-anel.png --box 08-probe.json [--which sem]
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageFilter, ImageStat


def pct(gray, p):
    hist = gray.histogram()
    total = sum(hist)
    if not total:
        return 0.0
    target = total * p / 100.0
    acc = 0
    for value, count in enumerate(hist):
        acc += count
        if acc >= target:
            return float(value)
    return 255.0


def measure(png, box, pad_frac=0.35, hud_guard=0.86, foot_from=0.74):
    img = Image.open(png).convert("RGB")
    w, h = img.size
    gray = img.convert("L")
    x, y, bw, bh = box["x"], box["y"], box["w"], box["h"]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(w, x + bw), min(h, y + bh)
    if x1 - x0 < 8 or y1 - y0 < 8:
        raise SystemExit(f"caixa degenerada: {box}")

    pad = max(6, int(round(min(bw, bh) * pad_frac)))
    # coroa: só o piso que a silhueta encosta (pernas/pés + a faixa abaixo dos pés)
    cy0 = int(y0 + bh * foot_from)
    ax0, ax1 = max(0, x0 - pad), min(w, x1 + pad)
    ay0, ay1 = cy0, min(h, int(h * hud_guard), y1 + pad)
    outer = gray.crop((ax0, ay0, ax1, ay1))

    body = gray.crop((x0, y0, x1, y1))

    # pixels da coroa que NÃO são corpo (recorte da caixa dentro da coroa)
    vals = []
    ox0, oy0 = x0 - ax0, y0 - ay0
    ox1, oy1 = x1 - ax0, y1 - ay0
    ow, oh = outer.size
    data = outer.load()
    for py in range(oh):
        for px in range(ow):
            if ox0 <= px < ox1 and oy0 <= py < oy1:
                continue
            vals.append(data[px, py])
    vals.sort()
    if not vals:
        raise SystemExit("coroa vazia")

    def q(p):
        return float(vals[min(len(vals) - 1, int(len(vals) * p / 100))])

    body_p90 = pct(body, 90)
    crown_p50 = q(50)
    ratio = body_p90 / crown_p50 if crown_p50 > 0 else 999.0
    edge = ImageStat.Stat(body.filter(ImageFilter.FIND_EDGES))
    return {
        "png": Path(png).name,
        "box": [x0, y0, x1 - x0, y1 - y0],
        "pad": pad,
        "bodyP90": body_p90,
        "bodyP50": pct(body, 50),
        "bodyP10": pct(body, 10),
        "crownP10": q(10),
        "crownP50": crown_p50,
        "crownP90": q(90),
        "borderRatio": round(ratio, 2),
        "edgeEnergy": round(edge.mean[0], 2),
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--png", required=True)
    ap.add_argument("--box", required=True, help="json do art2-probe")
    ap.add_argument("--which", default="auto", choices=["auto", "com", "sem"])
    ap.add_argument("--json", default=None)
    ap.add_argument("--pad", type=float, default=0.35)
    args = ap.parse_args(argv)

    data = json.loads(Path(args.box).read_text(encoding="utf-8"))
    which = args.which
    if which == "auto":
        which = "sem" if ("sem" in Path(args.png).name and data.get("boxSemAnel")) else "com"
    key = "boxSemAnel" if which == "sem" else "boxComAnel"
    holder = data.get(key) or data.get("boxComAnel") or {}
    if "box" not in holder:
        raise SystemExit(f"sem caixa em {args.box} ({key})")
    row = measure(args.png, holder["box"], args.pad)
    row["which"] = which
    row["classId"] = (holder.get("player") or {}).get("classId")
    pos = holder.get("player") or {}
    row["playerPos"] = [pos.get("x"), pos.get("z")]
    print(json.dumps(row, ensure_ascii=False))
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
