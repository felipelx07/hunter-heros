#!/usr/bin/env python3
"""
prepare-art-textures.py — deriva as texturas pintadas usadas pelo render (tarefa 05).

Origem (não é alterada): `assets/textures/arena_ground.png` (1024² RGBA) e
`assets/textures/foliage_clump.png` (512² RGB).
Destino: `v2/public/assets/textures/`.

Por que transformar:
- `arena_ground.png` é um hexágono sobre fundo cinza chapado (~20% dos cantos). Como
  textura de chão tileada, os cantos cinza virariam cunhas cinzas na arena. Recortamos
  o miolo do hexágono (só a superfície pintada) e o material usa `MirroredRepeatWrapping`,
  que fecha a costura sem precisar de tile gerado.
- `foliage_clump.png` não tem canal alfa (RGB, folhagem de ponta a ponta). Para usar como
  plano de arbusto/copa com alpha cutout, derivamos o alfa da própria luminância
  (folhas claras ficam, vãos escuros somem) multiplicado por uma máscara radial, o que dá
  uma silhueta de moita em vez de um retângulo de folhas.

Uso:
  python v2/tools/prepare-art-textures.py            # regrava as duas texturas
  python v2/tools/prepare-art-textures.py --check    # só lista o que seria gerado
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets" / "textures"
DST = ROOT / "v2" / "public" / "assets" / "textures"

GROUND_SIZE = 1024          # orçamento de chão: até 2048; 1024 é o teto de BUDGET.textureMax
FOLIAGE_SIZE = 512          # orçamento de folhagem: 512
GROUND_CROP = 0.78          # fração central do hexágono (descarta os cantos cinza)


def prepare_ground() -> tuple[Path, str]:
    src = Image.open(SRC / "arena_ground.png").convert("RGB")
    w, h = src.size
    inset = (1 - GROUND_CROP) / 2
    box = (round(w * inset), round(h * inset), round(w * (1 - inset)), round(h * (1 - inset)))
    crop = src.crop(box)
    # o miolo tem pouco contraste: um leve S-curve faz o detalhe sobreviver ao tone mapping
    crop = crop.point(lambda v: max(0, min(255, round(255 * (0.5 + (v / 255 - 0.5) * 1.12)))))
    out = crop.resize((GROUND_SIZE, GROUND_SIZE), Image.LANCZOS)
    dst = DST / "arena_ground.jpg"
    out.save(dst, "JPEG", quality=90, optimize=True, progressive=True)
    return dst, f"crop {box} -> {GROUND_SIZE}² JPEG q90"


def prepare_foliage() -> tuple[Path, str]:
    """Alfa derivado: a imagem é escura e sem alfa (luminância entre ~45 e ~100).

    O stretch usa os percentis 2/98 da própria imagem — assim a calibração não vira
    número mágico e continua valendo se o asset for regerado. Os vãos escuros entre
    folhas viram buracos (alpha cutout); a máscara radial dá a silhueta de moita.
    """
    src = Image.open(SRC / "foliage_clump.png").convert("RGB")
    rgb = np.asarray(src, dtype=np.float32) / 255.0
    lum = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    lo, hi = np.percentile(lum, [2, 98])
    norm = np.clip((lum - lo) / max(1e-4, hi - lo), 0.0, 1.0)

    h, w = norm.shape
    yy, xx = np.mgrid[0:h, 0:w]
    rad = np.hypot((xx - (w - 1) / 2) / ((w - 1) / 2), (yy - (h - 1) / 2) / ((h - 1) / 2))
    radial = 1.0 - smoothstep(0.45, 1.0, rad)

    leaf = smoothstep(0.12, 0.55, norm)
    alpha = smoothstep(0.30, 0.62, leaf * radial)

    rgba = np.dstack([rgb, alpha])
    out = Image.fromarray((np.clip(rgba, 0, 1) * 255).astype(np.uint8), "RGBA")
    out = out.resize((FOLIAGE_SIZE, FOLIAGE_SIZE), Image.LANCZOS)
    dst = DST / "foliage_clump.png"
    out.save(dst, "PNG", optimize=True)
    opaque = float((np.asarray(out)[:, :, 3] > 128).mean())
    return dst, f"alpha dos percentis {lo:.2f}/{hi:.2f} + máscara radial -> {FOLIAGE_SIZE}² PNG ({opaque:.0%} opaco)"


def smoothstep(edge0: float, edge1: float, x: float):
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="não grava, só descreve")
    args = ap.parse_args()

    if not (SRC / "arena_ground.png").exists() or not (SRC / "foliage_clump.png").exists():
        raise SystemExit(f"origens não encontradas em {SRC}")
    DST.mkdir(parents=True, exist_ok=True)

    if args.check:
        print(f"chão:    {(SRC / 'arena_ground.png').stat().st_size / 1e6:.1f} MB -> "
              f"{DST / 'arena_ground.jpg'} ({GROUND_SIZE}², crop {GROUND_CROP})")
        print(f"folhagem:{(SRC / 'foliage_clump.png').stat().st_size / 1e3:.0f} KB -> "
              f"{DST / 'foliage_clump.png'} ({FOLIAGE_SIZE}², alfa derivado)")
        return

    for fn in (prepare_ground, prepare_foliage):
        dst, note = fn()
        print(f"{dst.relative_to(ROOT)}  {dst.stat().st_size / 1024:.0f} KB  ({note})")


if __name__ == "__main__":
    main()
