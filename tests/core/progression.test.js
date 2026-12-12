import { describe, expect, it } from 'vitest';
import {
  createState, xpToNext, xpTotalFor, maxHpOf,
} from '../../src/core/gameState.js';
import { grantXp } from '../../src/core/sim.js';
import { ATTRIBUTES, CLASSES, PROGRESSION } from '../../src/core/params.js';

describe('curva de XP (docs/06)', () => {
  it('custo por nível segue round(4 * 1.15^(L-1))', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(xpToNext))
      .toEqual([4, 5, 5, 6, 7, 8, 9, 11, 12, 14, 16]);
    expect(xpToNext(12)).toBeNull();
  });

  it('nível 12 custa 97 XP acumulados', () => {
    expect(xpTotalFor(12)).toBe(PROGRESSION.totalXpToMax);
    expect(PROGRESSION.totalXpToMax).toBe(97);
  });

  it('grantXp sobe até o nível 12 e gasta o ponto no menor atributo', () => {
    const state = createState({ seed: 11, mode: 'sponsor' });
    const actor = state.actors.find((a) => a.kind === 'tribute');
    const before = { ...actor.attrs };
    grantXp(state, actor, 97);
    expect(actor.level).toBe(PROGRESSION.maxLevel);
    const growth = Object.values(actor.growth).reduce((s, v) => s + v, 0);
    expect(growth).toBeGreaterThan(8);
    for (const k of ['FOR', 'AGI', 'PER', 'CAR']) {
      expect(actor.growth[k]).toBeLessThanOrEqual(ATTRIBUTES.growthCap);
      expect(actor.attrs[k]).toBeLessThanOrEqual(ATTRIBUTES.absoluteCap);
    }
    const raised = Object.keys(before).filter((k) => actor.attrs[k] > before[k]);
    expect(raised.length).toBeGreaterThan(0);
  });

  it('sim.grantXp recalcula a vida máxima', () => {
    const state = createState({ seed: 12, mode: 'sponsor' });
    const actor = state.actors.find((a) => a.kind === 'tribute' && a.attrs.FOR < 5);
    const hpBefore = actor.maxHp;
    grantXp(state, actor, 40);
    expect(actor.level).toBeGreaterThan(1);
    expect(actor.maxHp).toBe(maxHpOf(actor));
    expect(actor.maxHp).toBeGreaterThanOrEqual(hpBefore - 8);
    expect(CLASSES[actor.classId].hp).toBeGreaterThan(0);
  });

  it('não passa do teto de nível por XP', () => {
    const state = createState({ seed: 13, mode: 'sponsor' });
    const actor = state.actors.find((a) => a.kind === 'tribute');
    grantXp(state, actor, 100000);
    expect(actor.level).toBe(12);
  });
});
