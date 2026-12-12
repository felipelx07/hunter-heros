"""Reescreve a secao `champions` do manifesto publicado com os tres LODs.

Existe porque o passo de publish do build-assets.mjs pode parar em outro grupo (fauna/props)
antes de gravar o manifesto: este script le os GLB que ja estao em public/assets/champions e
deixa o manifesto consistente com o disco, sem tocar nos outros grupos.

    python v2/tools/blender/fix_manifest.py [--dry]

Regra: `champions[classe].file` aponta o **far** (5 k) — o runtime atual carrega esse arquivo
para os 24 tributos; `lods` traz hero/mid/far para o encaixe por distancia.
"""
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'v2/public/assets'
MANIFEST = OUT / 'manifest.json'
CLASSES = ('vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino')
TEXTURE_LIMIT = {'hero': 1024, 'mid': 512, 'far': 1024}


def glb_stats(path):
    buf = path.read_bytes()
    if buf[:4] != b'glTF':
        raise ValueError(f'nao e GLB: {path}')
    length = struct.unpack_from('<I', buf, 12)[0]
    doc = json.loads(buf[20:20 + length])
    tris = 0
    for mesh in doc['meshes']:
        for prim in mesh['primitives']:
            tris += doc['accessors'][prim['indices']]['count'] // 3
    textures = []
    for img in doc.get('images', []):
        view = doc['bufferViews'][img['bufferView']]
        start = view.get('byteOffset', 0)
        if img.get('mimeType') == 'image/jpeg':
            i = start + 2
            while i + 9 < start + view['byteLength']:
                if buf[i] != 0xFF:
                    break
                marker = buf[i + 1]
                if marker in (0xC0, 0xC1, 0xC2):
                    textures.append([struct.unpack_from('>H', buf, i + 7)[0],
                                     struct.unpack_from('>H', buf, i + 5)[0]])
                    break
                size = struct.unpack_from('>H', buf, i + 2)[0]
                if size < 2:
                    break
                i += size + 2
        elif img.get('mimeType') == 'image/png':
            textures.append([struct.unpack_from('>I', buf, start + 16)[0],
                             struct.unpack_from('>I', buf, start + 20)[0]])
    return dict(
        bytes=len(buf), kb=round(len(buf) / 1024), tris=tris,
        bones=sum(len(s['joints']) for s in doc.get('skins', [])),
        materials=len(doc.get('materials', [])),
        clips=sorted(a['name'] for a in doc.get('animations', [])),
        textures=textures,
        compression='none',
    )


def main():
    dry = '--dry' in sys.argv
    manifest = json.loads(MANIFEST.read_text(encoding='utf8'))
    champs = manifest.setdefault('champions', {})
    for cls in CLASSES:
        lods = {}
        for lod in ('hero', 'mid', 'far'):
            name = f'{cls}.glb' if lod in ('hero', 'far') and lod == 'hero' else f'{cls}_{lod}.glb'
            name = f'{cls}.glb' if lod == 'hero' else f'{cls}_{lod}.glb'
            path = OUT / 'champions' / name
            if not path.exists():
                raise SystemExit(f'falta {path}')
            stats = glb_stats(path)
            lods[lod] = dict(file=f'/assets/champions/{name}', textureLimit=TEXTURE_LIMIT[lod], **stats)
        prev = champs.get(cls, {})
        entry = dict(lods['far'])
        entry['source'] = prev.get('source', f'/assets/champions/{cls}_far.glb')
        entry['rigged'] = bool(lods['far']['bones'])
        entry['lods'] = lods
        champs[cls] = entry
        print(cls, {k: (v['tris'], v['kb'], v['bones']) for k, v in lods.items()})
    text = json.dumps(manifest, indent=2) + '\n'
    if dry:
        print(text[:600])
        return
    tmp = MANIFEST.with_suffix('.json.tmp')
    tmp.write_text(text, encoding='utf8')
    tmp.replace(MANIFEST)
    print('manifesto atualizado')


if __name__ == '__main__':
    main()
