"""Junta as medidas da rodada 12 (campeoes) num digest para o relatorio.

    python digest.py <stage/build.json> <dir com gait_*.json> <dir com check_*.json> <out.json>
"""
import json
import sys
from pathlib import Path

build_path, gait_dir, check_dir, out = sys.argv[1:5]
build = json.loads(Path(build_path).read_text(encoding='utf8'))
gait_dir, check_dir = Path(gait_dir), Path(check_dir)
rows = []
for rep in build:
    cls = rep['cls']
    gait = json.loads((gait_dir / f'gait_{cls}.json').read_text(encoding='utf8'))
    check = json.loads((check_dir / f'check_{cls}.json').read_text(encoding='utf8'))
    rows.append(dict(
        cls=cls, hero=rep['hero_tris'], mid=rep['mid_tris'], bones=rep['bones'],
        scale=rep['scale'], skin=rep['skin'], skin_s=rep['skin_seconds'],
        kb_hero=rep['files']['hero']['kb'], kb_mid=rep['files']['mid']['kb'],
        clips={k: dict(keys=v['keys'], seconds=v['duration'], source=v['source'])
               for k, v in rep['clips'].items()},
        gait={k: dict(duration=v['duration'], implied=v['implied_speed'],
                      stance={s: f['stance_time'] for s, f in v['feet'].items()},
                      travel={s: f['travel'] for s, f in v['feet'].items()},
                      speed={s: f['speed'] for s, f in v['feet'].items()},
                      min_height={s: f['min_height'] for s, f in v['feet'].items()})
              for k, v in gait.items()},
        ground=rep['ground'],
        weights=check['weights'], inside_ok=check['bones_inside_ok'],
        inside={k: v['inside_ratio'] for k, v in check['bones_inside'].items()},
        deform={k: {kk: vv for kk, vv in v.items() if kk not in ('worst', 'flattest')}
                for k, v in check['deform'].items()},
    ))
Path(out).write_text(json.dumps(rows, indent=1), encoding='utf8')
print(json.dumps(rows, indent=1)[:2000])
