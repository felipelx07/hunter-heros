import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createFog, collectVisionSources, collectOccluders, FOG_EXTENT } from '../../src/render/fog.js';
import { createFogUniforms } from '../../src/render/shaders/fog.js';
import { MATCH, VISION, LOOP } from '../../src/core/params.js';

function actor(id, x, z, extra = {}) {
  return { id, pos: { x, z }, alive: true, classId: 'cacadora', groupId: null, ...extra };
}

const PARAMS = { MATCH, VISION };

describe('fontes de visão', () => {
  it('jogador + aliados, nunca inimigos', () => {
    const state = {
      playerId: 1,
      actors: [
        actor(1, 0, 0, { groupId: 7 }),
        actor(2, 10, 0, { groupId: 7 }),
        actor(3, -10, 0, { groupId: null }),
        actor(4, 20, 0, { alive: false, groupId: 7 }),
      ],
    };
    const { circles, spectator } = collectVisionSources(state, PARAMS);
    expect(spectator).toBe(false);
    expect(circles.map((c) => c.x).sort()).toEqual([0, 10]);
    for (const c of circles) expect(c.r).toBeGreaterThanOrEqual(9);
  });

  it('sem jogador identificado (preview) usa todos os vivos', () => {
    const state = { actors: [actor(1, 0, 0), actor(2, 5, 5), actor(3, 9, 9, { alive: false })] };
    const { circles } = collectVisionSources(state, PARAMS);
    expect(circles.length).toBe(2);
  });

  it('espectador vê tudo', () => {
    expect(collectVisionSources({ mode: 'sponsor', actors: [] }, PARAMS).spectator).toBe(true);
    expect(collectVisionSources({ spectator: true, actors: [] }, PARAMS).spectator).toBe(true);
  });

  it('aceita áreas de revelação', () => {
    const state = {
      playerId: 1,
      actors: [actor(1, 0, 0)],
      effects: [{ type: 'reveal', pos: { x: 20, z: 20 }, radius: 7 }],
    };
    const { circles } = collectVisionSources(state, PARAMS);
    expect(circles.some((c) => c.x === 20 && c.r === 7)).toBe(true);
  });

  it('limita ao máximo de círculos do shader', () => {
    const actors = Array.from({ length: 80 }, (_, i) => actor(i, i, 0));
    const { circles } = collectVisionSources({ actors }, PARAMS);
    expect(circles.length).toBeLessThanOrEqual(32);
  });
});

describe('createFog', () => {
  function makeFakeWorld(layout = []) {
    return { fogUniforms: createFogUniforms(), fogAnchor: null, layout };
  }

  it('aplica estados: não explorado, explorado e em visão', () => {
    const world = makeFakeWorld();
    const fog = createFog(world, PARAMS);
    expect(world.fogUniforms.uFogLevels.value.x).toBe(VISION.fogUnexploredAlpha);
    expect(world.fogUniforms.uFogLevels.value.y).toBe(VISION.fogExploredAlpha);

    expect(fog.isVisible(0, 0)).toBe(false);
    expect(fog.isExplored(0, 0)).toBe(false);

    const state = { playerId: 1, actors: [actor(1, 0, 0)] };
    fog.update(state, 1);
    expect(fog.isVisible(0, 0)).toBe(true);
    expect(fog.isExplored(0, 0)).toBe(true);
    expect(fog.isExplored(55, 0)).toBe(false);

    // anda para longe: o antigo fica explorado, não visível
    fog.update({ playerId: 1, actors: [actor(1, 40, 0)] }, 1);
    expect(fog.isVisible(0, 0)).toBe(false);
    expect(fog.isExplored(0, 0)).toBe(true);
    expect(fog.isVisible(40, 0)).toBe(true);
    fog.dispose();
  });

  it('cada chamada recalcula (o main limita a 10 Hz)', () => {
    const world = makeFakeWorld();
    const fog = createFog(world, PARAMS);
    fog.update({ playerId: 1, actors: [actor(1, 0, 0)] }, 1);
    const first = fog.circles;
    fog.update({ playerId: 1, actors: [actor(1, 30, 0)] }, 0.05);
    expect(fog.circles).not.toBe(first);
    expect(fog.circles[0].x).toBe(30);
    fog.dispose();
  });

  it('setEnabled(false) congela a névoa', () => {
    const world = makeFakeWorld();
    const fog = createFog(world, PARAMS);
    fog.update({ playerId: 1, actors: [actor(1, 0, 0)] }, 1);
    expect(fog.isVisible(0, 0)).toBe(true);
    fog.setEnabled(false);
    fog.update({ playerId: 1, actors: [actor(1, 40, 0)] }, 1);
    expect(fog.isVisible(0, 0)).toBe(true);
    expect(world.fogUniforms.uFogReady.value).toBe(0);
    fog.dispose();
  });

  it('espectador explora o mapa inteiro e desliga a máscara', () => {
    const world = makeFakeWorld();
    const fog = createFog(world, PARAMS);
    fog.update({ mode: 'sponsor', actors: [actor(1, 0, 0)] }, 1);
    expect(fog.isExplored(FOG_EXTENT - 1, 0)).toBe(true);
    expect(world.fogUniforms.uFogReady.value).toBe(0);
    fog.dispose();
  });

  it('lê oclusores do layout para sombras de visão', () => {
    const layout = [
      { x: 0, z: 0, occluder: true, collider: { type: 'circle', r: 2.5 } },
      { x: 10, z: 0, occluder: true, collider: { type: 'box', w: 4, d: 2 } },
      { x: 20, z: 0, occluder: false, collider: { type: 'circle', r: 1 } },
    ];
    const occ = collectOccluders({ layout });
    expect(occ.length).toBe(2);
    expect(occ[0]).toEqual({ x: 0, z: 0, r: 2.5 });
    expect(occ[1].r).toBe(2);
  });
});
