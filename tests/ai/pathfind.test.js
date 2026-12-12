import { describe, expect, it } from 'vitest';
import { createNav, findPath, hasLineOfSight, isWalkableAt, hexDistance } from '../../src/ai/pathfind.js';
import { MATCH } from '../../src/core/params.js';

const nav = createNav();

function minCenterDistance(path) {
  return Math.min(...path.map((p) => Math.hypot(p.x, p.z)));
}

describe('grade e A* (protótipo 1043–1204)', () => {
  it('contorna a Cornucópia em vez de atravessar', () => {
    const path = findPath(nav, { x: -12, z: 0 }, { x: 12, z: 0 });
    expect(path).not.toBeNull();
    expect(path.length).toBeGreaterThan(0);
    for (const p of path) {
      expect(Math.hypot(p.x, p.z)).toBeGreaterThan(MATCH.corridorRadius);
      expect(isWalkableAt(nav, p.x, p.z)).toBe(true);
    }
    expect(minCenterDistance(path)).toBeGreaterThanOrEqual(MATCH.corridorRadius + MATCH.tributeRadius - 0.01);
  });

  it('não sai do hexágono jogável', () => {
    const path = findPath(nav, { x: -55, z: 0 }, { x: 55, z: 0 }, 3000);
    expect(path).not.toBeNull();
    for (const p of path) expect(hexDistance(p.x, p.z)).toBeLessThanOrEqual(MATCH.arenaRadius);
  });

  it('acha caminho para o outro lado passando pelo anel externo', () => {
    const path = findPath(nav, { x: 0, z: -48 }, { x: 0, z: 48 }, 3000);
    expect(path).not.toBeNull();
    expect(path.length).toBeGreaterThan(1);
    for (const p of path) {
      expect(isWalkableAt(nav, p.x, p.z)).toBe(true);
      expect(Math.hypot(p.x, p.z)).toBeGreaterThanOrEqual(MATCH.corridorRadius);
    }
  });

  it('linha de visão é bloqueada pela Cornucópia', () => {
    expect(hasLineOfSight(nav, { x: -10, z: 0 }, { x: 10, z: 0 })).toBe(false);
    expect(hasLineOfSight(nav, { x: -10, z: 8 }, { x: 10, z: 8 })).toBe(true);
  });

  it('devolve null quando não há célula andável', () => {
    const blocked = createNav(16);
    blocked.walkable.fill(1);
    expect(findPath(blocked, { x: 0, z: 0 }, { x: 5, z: 5 })).toBeNull();
  });

  it('caminho curto com linha de visão tem um único waypoint', () => {
    const path = findPath(nav, { x: 20, z: 20 }, { x: 26, z: 24 });
    expect(path).toHaveLength(1);
    expect(isWalkableAt(nav, path[0].x, path[0].z)).toBe(true);
  });
});
